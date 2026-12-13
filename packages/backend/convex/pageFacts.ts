// Page facts (ADR-0005 option C, scheduled as ADR-0008 amends it). A lot's
// rendered product page is read while a page fact is still missing after
// the merge: the crawl-end sweep asks for the roaster's lots, the lot page
// asks through `request`, the recommendation worker asks for a candidate.
// One page text (Firecrawl's rendered page, else the shop's own page),
// split into lines, then ONE Jev request picks one line per field (or
// none) and passes or fails each note-shaped line (ADR-0010). Code cuts the
// value from the picked line with the field's own cutter and the shared
// per-field shape gates it (extraction.pageFactsFromPicks), then it is
// stored in `products.pageFacts`, which the feed write never touches.
// Every scheduled read also leaves one trace row (ADR-0018): the read
// returns the draft, `scrape` records it with the outcome.

import { HOUR, MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { FirecrawlClient } from "@firecrawl/firecrawl-convex";
import { ConvexError, v } from "convex/values";

import { components, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import {
	env,
	internalAction,
	internalMutation,
	mutation,
} from "./_generated/server";
import type { ActionCtx, MutationCtx } from "./_generated/server";
import {
	distinctNotes,
	pageElements,
	pageFactsFromPicks,
	pageTextFromHtml,
} from "./extraction";
import type { PageElements } from "./extraction";
import { NOT_STATED, VOCABULARY_CHOICES } from "./factVocabulary";
import type { CanonicalField } from "./factVocabulary";
import {
	askJev,
	JEV_MODEL,
	jevChoice,
	jevNoul,
	pickProbability,
	runnerUp,
} from "./jev";
import type { JevQuestion } from "./jev";
import {
	canonicalFactConfidenceValidator,
	canonicalFactsValidator,
	MAX_NOTES,
	needsPageFacts,
	pageFactConfidenceValidator,
	pageFactsValidator,
} from "./lotFacts";
import type {
	CanonicalFactConfidence,
	CanonicalFacts,
	PageFactConfidence,
	PageFacts,
} from "./lotFacts";
import { lotShopUrl } from "./lotUrl";
import {
	CHOICE_FIELDS,
	producerQuestion,
	NOTE_QUESTION,
	SENTENCE_QUESTION,
	coffeePhrase,
} from "./pageQuestions";
import type { ChoiceField } from "./pageQuestions";
import { emptyTraceDraft, MAX_TRACE_NOTES } from "./pipelineTrace";
import type {
	JevStatus,
	RunStage,
	TraceDraft,
	TraceOutcome,
	TraceSource,
} from "./pipelineTrace";
import { producerCandidates, producerVerdicts, producerKey } from "./producers";
import type { ProducerCandidate } from "./producers";
import { isDemo, isReadOnly } from "./readOnly";
import { sentenceCandidates } from "./recommendationRules";

/** Anyone can open a lot page, so the spend is capped deployment-wide. */
export const PAGE_FACTS_PER_HOUR = 20;
/**
 * The Free plan's /scrape limit (10 a minute, 2 concurrent), which the
 * prod key is on. The limit counts per team, so the crawler's own scrapes
 * (collection pages, product pages, bot-protected feeds) draw from the
 * same 10 without passing through the read budget. Raise it with the plan.
 */
export const FIRECRAWL_PLAN_SCRAPES_PER_MINUTE = 10;
/**
 * The deployment's Firecrawl read budget: page reads a minute across every
 * sweep and the recommendation worker (ADR-0010). One cron tick crawls
 * every source, and twenty roasters' sweeps at once would otherwise send
 * hundreds of reads into Firecrawl's per-minute limit. A read the budget
 * defers keeps its schedule stamp, is not a counted attempt, and reserves
 * the slot it runs in (see scrape).
 *
 * One under the plan's figure because the bucket holds one token: a bucket
 * admits its capacity plus its rate inside any fixed minute, Firecrawl's
 * minute is fixed, and Firecrawl counts every request against it, the
 * component's three retries of a 429 included. One read over the line
 * therefore costs the rest of the minute, so the budget never bursts.
 */
export const FIRECRAWL_READS_PER_MINUTE = FIRECRAWL_PLAN_SCRAPES_PER_MINUTE - 1;
/**
 * Lots one crawl's sweep reads (ADR-0008). The first sweeps of a catalog
 * are a backfill spread over crawls; after that a crawl finds only its new
 * lots and the retries the cap allows, so this mostly bounds a Jev outage's
 * retry cost.
 */
export const PAGE_SWEEP_PER_CRAWL = 25;
/** Reads in one sweep are spaced so a shop sees one request at a time. */
export const PAGE_SWEEP_SPACING_MS = 2000;
/** Current lots one sweep considers; above any real catalog (Sey ~900). */
const PAGE_SWEEP_SCAN_LIMIT = 1000;
/**
 * Variety, elevation and producer do not change between crawls, so a page
 * Firecrawl read within a day is good enough (a fresh scrape is slower and
 * fails more often; a cached one costs the same credit). No custom headers
 * here: they bypass the cache, and the facts do not depend on the market.
 */
export const PAGE_FACTS_MAX_AGE_MS = 24 * 60 * 60_000;

const limiter = new RateLimiter(components.rateLimiter, {
	firecrawlReads: {
		capacity: 1,
		kind: "token bucket",
		period: MINUTE,
		rate: FIRECRAWL_READS_PER_MINUTE,
	},
	pageFacts: { kind: "fixed window", period: HOUR, rate: PAGE_FACTS_PER_HOUR },
});

/**
 * The page was never asked (no budget, or Firecrawl's own limit): the read
 * can run again after `retryAfter` ms. `reserved` says the budget already
 * holds a slot for it then, so the rerun must not take another.
 */
export class ReadDeferredError extends Error {
	override name = "ReadDeferredError";
	readonly retryAfter: number;
	readonly reserved: boolean;
	constructor(retryAfter: number, reserved = false) {
		super(`page read deferred ${retryAfter}ms`);
		this.retryAfter = retryAfter;
		this.reserved = reserved;
	}
}
const firecrawl = new FirecrawlClient(components.firecrawl);

/**
 * Jev's context rot: accuracy falls as the state grows, so the page state
 * is the head of the page text (chrome already dropped; specs sit at the
 * top of a product page), not the whole document. Jev's own limit is 32k
 * tokens for state; this stays far below it. The options are lines of the
 * same head, so the cap bounds them too (ADR-0010).
 */
const JEV_STATE_LIMIT = 12_000;
/** The escape-hatch option on every field Choice. */
const NONE_OPTION = "none";
/** A Noul at or above this is a yes. */
const YES = 0.5;
// A borderline mention can be a harvested cherry rather than a flavor.
const MIN_NOTE_YES = 0.65;
/** A page read contributes at most this many description sentences. */
const MAX_PAGE_SENTENCES = 3;
/** Firecrawl's rate limit: the page was never asked, so the shop is tried and the read is deferred, not counted (see readPage). */
const RATE_LIMITED_STATUS = 429;
/**
 * Times a scheduled read is put off before the lot waits for its next
 * window instead. The budget costs one deferral (the read reserves its
 * slot); each Firecrawl 429 (the crawler shares the team's limit) costs
 * one more, and a reserved read keeps its slot through them.
 */
export const MAX_READ_DEFERRALS = 5;
/** Whether Firecrawl answered with its rate limit rather than with the page. */
const isRateLimited = (error: unknown): boolean =>
	error instanceof ConvexError &&
	typeof error.data === "object" &&
	error.data !== null &&
	(error.data as { status?: unknown }).status === RATE_LIMITED_STATUS;
/** A shop that has not answered by then is read through Firecrawl instead. */
const PAGE_FETCH_TIMEOUT_MS = 15_000;
/** Shopify and WooCommerce themes serve a browser the full page; a bare client UA can get a challenge page. */
const PAGE_FETCH_HEADERS: Record<string, string> = {
	accept: "text/html",
	"user-agent":
		"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36 nouveau-crawler",
};

/** The state's first line when the read knows the lot's name. */
const coffeeLine = (name: string): string =>
	name === "" ? "" : `Coffee: ${name}\n`;

/**
 * The head of the page text that fits Jev's state beside the lot's name:
 * the lines Jev can pick from. A cut that lands mid-line drops the
 * fragment, so no option is part of a line.
 */
export const pageHead = (pageText: string, name: string): string => {
	const limit = JEV_STATE_LIMIT - coffeeLine(name).length;
	if (pageText.length <= limit) {
		return pageText;
	}
	const head = pageText.slice(0, limit);
	return head.slice(0, Math.max(0, head.lastIndexOf("\n")));
};

/** The question key of one vocabulary Choice (ADR-0010, amended 2026-09-21). */
const canonicalKey = (id: CanonicalField): string => `canon_${id}`;

/** The Choice options: the page's lines, minus one that spells the hatch, then the hatch. */
const choiceOptions = (elements: PageElements): string[] => [
	...elements.lines.filter((line) => line !== NONE_OPTION),
	NONE_OPTION,
];

/** The state Jev reads: the lot's name first, then the head of the page text. */
export const pageJevState = (pageText: string, name: string): string =>
	`${coffeeLine(name)}${pageHead(pageText, name)}`;

/**
 * The page read's questions: one Choice per field over every line of the
 * page head, one Choice per closed vocabulary (origin country, process
 * family, roast level band, altitude band), one Noul per note-shaped line
 * and per description-sentence candidate, all in a single /v1/systemone
 * request (Jev evaluates them against the state in parallel, so extra
 * questions cost almost nothing; the probe sent 227 options and 233
 * questions for one page). Every question names the lot when the read
 * knows its name.
 */
export const pageJevQuestions = (
	elements: PageElements,
	sentences: readonly string[],
	name = "",
	producers: ProducerCandidate[] = []
): Record<string, JevQuestion> => {
	const coffee = coffeePhrase(name);
	const questions: Record<string, JevQuestion> = {};
	const lines = choiceOptions(elements);
	if (lines.length > 1) {
		const options = {
			...Object.fromEntries(lines.map((line) => [line, null])),
			[NONE_OPTION]: "The page does not state this about this specific coffee.",
		};
		for (const [field, instructions] of CHOICE_FIELDS) {
			questions[field] = {
				criteria: options,
				instructions: instructions.replaceAll("%COFFEE%", coffee),
				type: "choice",
			};
		}
	}
	for (const choice of VOCABULARY_CHOICES) {
		questions[canonicalKey(choice.id)] = {
			criteria: choice.criteria,
			instructions: choice.instructions.replaceAll("%COFFEE%", coffee),
			type: "choice",
		};
	}
	for (const [index, note] of elements.noteCandidates.entries()) {
		questions[`note_${index}`] = {
			...NOTE_QUESTION,
			instructions: NOTE_QUESTION.instructions
				.replaceAll("%NOTE%", note)
				.replaceAll("%COFFEE%", coffee),
		};
	}
	for (const [i, candidate] of producers.entries()) {
		questions[`producer_${i}`] = {
			type: "noul",
			instructions: producerQuestion(name, candidate.name, candidate.quote),
		};
	}
	const sentenceQuestion: JevQuestion = {
		...SENTENCE_QUESTION,
		instructions: SENTENCE_QUESTION.instructions.replaceAll("%COFFEE%", coffee),
	};
	for (const index of sentences.keys()) {
		questions[`sentence_${index}`] = sentenceQuestion;
	}
	return questions;
};

/** What one answer map yields: the verified facts, Jev's probability per kept fact, the canonical enums, the approved sentences, and the trace's view of all of it. */
interface Picks {
	canonical: CanonicalFacts;
	canonicalConfidence: CanonicalFactConfidence;
	confidence: PageFactConfidence;
	facts: PageFacts;
	sentences: string[];
	/** Every candidate with its probability and verdict (ADR-0018), from the same answers. */
	trace: Pick<
		TraceDraft,
		"canonical" | "notes" | "picks" | "sentences" | "producerCandidates"
	>;
}

/**
 * The canonical enums out of one answer map. Each answer is narrowed
 * against its own vocabulary plus the hatch; a choice outside it is a
 * protocol error and leaves the field unset, and `not_stated` leaves it
 * unset by meaning. Never defaulted.
 */
const canonicalFromAnswers = (
	answers: Record<string, unknown>
): Pick<Picks, "canonical" | "canonicalConfidence"> & {
	trace: TraceDraft["canonical"];
} => {
	const canonical: Record<string, string> = {};
	const canonicalConfidence: CanonicalFactConfidence = {};
	const trace: TraceDraft["canonical"] = [];
	for (const choice of VOCABULARY_CHOICES) {
		const chosen = jevChoice(answers[canonicalKey(choice.id)], [
			...choice.options,
			NOT_STATED,
		]);
		if (chosen === null) {
			continue;
		}
		const probability = pickProbability(chosen);
		const second = runnerUp(chosen.probabilities, chosen.choice);
		trace.push({
			choice: chosen.choice,
			field: choice.id,
			...(probability === undefined ? {} : { probability }),
			...(second === null ? {} : { runnerUp: second }),
		});
		if (chosen.choice === NOT_STATED) {
			continue;
		}
		canonical[choice.id] = chosen.choice;
		if (probability !== undefined) {
			canonicalConfidence[choice.id] = probability;
		}
	}
	// Every stored key was checked against its field's own option list above.
	return { canonical: canonical as CanonicalFacts, canonicalConfidence, trace };
};

/** The trace's view of the note Nouls: every candidate Jev answered, capped at MAX_TRACE_NOTES by probability. */
const traceNotes = (
	answers: Record<string, unknown>,
	elements: PageElements,
	stored: readonly string[]
): TraceDraft["notes"] => {
	const kept = new Set(stored.map((note) => note.toLowerCase()));
	const notes: TraceDraft["notes"] = [];
	for (const [index, note] of elements.noteCandidates.entries()) {
		const probability = jevNoul(answers[`note_${index}`]);
		if (probability !== null) {
			notes.push({ kept: kept.has(note.toLowerCase()), note, probability });
		}
	}
	if (notes.length <= MAX_TRACE_NOTES) {
		return notes;
	}
	const ranked = notes.map((item, index) => ({ index, item }));
	// oxlint-disable-next-line unicorn/no-array-sort -- ES2021 backend; ranked is this function's own array
	ranked.sort(
		(a, b) => b.item.probability - a.item.probability || a.index - b.index
	);
	return ranked.slice(0, MAX_TRACE_NOTES).map(({ item }) => item);
};

const applyProducerChecks = (
	facts: PageFacts,
	confidence: PageFactConfidence,
	producers: ProducerCandidate[],
	answers: Record<string, unknown>
) => {
	const producerChecks = producerVerdicts(producers, answers);
	const accepted = producerChecks.filter((p) => p.kept);
	// The old line choice remains a fallback for a name the proposer missed.
	// Never let it restore a candidate Jev explicitly rejected.
	if (accepted.length) {
		facts.producers = accepted.map((p) => p.name);
		confidence.producers = accepted.map((p) => p.probability);
		delete facts.producer;
	} else if (
		facts.producer &&
		producerChecks.some(
			(p) => producerKey(p.name) === producerKey(facts.producer ?? "")
		)
	) {
		delete facts.producer;
	}
	return producerChecks;
};

const acceptedNotes = (
	answers: Record<string, unknown>,
	elements: PageElements
) => {
	// The notes Jev passed, highest probability first, page order for ties,
	// capped at MAX_NOTES before the cut so the cap is Jev's ranking.
	const passedNotes: { index: number; note: string; probability: number }[] =
		[];
	for (const [index, note] of elements.noteCandidates.entries()) {
		const yes = jevNoul(answers[`note_${index}`]);
		if (yes !== null && yes >= MIN_NOTE_YES && yes <= 1) {
			passedNotes.push({ index, note, probability: yes });
		}
	}
	// oxlint-disable-next-line unicorn/no-array-sort -- ES2021 backend; passedNotes is this function's own array
	passedNotes.sort(
		(a, b) => b.probability - a.probability || a.index - b.index
	);
	return distinctNotes(passedNotes, elements.noteLines).slice(0, MAX_NOTES);
};

/**
 * The lines out of one answer map, then the facts cut from them. A choice
 * outside the sent lines or the none hatch is a protocol error and leaves
 * the field unset, never defaulted. The confidence per field is the
 * probability Jev gave the picked line, kept only for a field the cut and
 * the verifier kept, so a stored confidence always has a stored fact
 * beside it.
 */
const picksFromAnswers = (
	answers: Record<string, unknown>,
	elements: PageElements,
	sentences: readonly string[],
	producers: ProducerCandidate[]
): Picks => {
	const picks: PageFacts = {};
	const picked: Partial<Record<ChoiceField, number>> = {};
	const chosenByField: Partial<
		Record<ChoiceField, ReturnType<typeof jevChoice>>
	> = {};
	const options = choiceOptions(elements);
	for (const [field] of CHOICE_FIELDS) {
		const chosen =
			options.length === 1 ? null : jevChoice(answers[field], options);
		chosenByField[field] = chosen;
		if (chosen === null || chosen.choice === NONE_OPTION) {
			continue;
		}
		picks[field] = chosen.choice;
		const probability = pickProbability(chosen);
		if (probability !== undefined) {
			picked[field] = probability;
		}
	}
	const topNotes = acceptedNotes(answers, elements);
	if (topNotes.length > 0) {
		picks.tastingNotes = topNotes.map((item) => item.note);
	}
	const approved: string[] = [];
	const sentenceNouls: { probability: number; sentence: string }[] = [];
	for (const [index, sentence] of sentences.entries()) {
		const yes = jevNoul(answers[`sentence_${index}`]);
		if (yes === null) {
			continue;
		}
		sentenceNouls.push({ probability: yes, sentence });
		if (yes >= YES) {
			approved.push(sentence);
		}
	}
	const keptSentences = approved.slice(0, MAX_PAGE_SENTENCES);
	const facts = pageFactsFromPicks(picks);
	const confidence: PageFactConfidence = {};
	const producerChecks = applyProducerChecks(
		facts,
		confidence,
		producers,
		answers
	);
	for (const [field] of CHOICE_FIELDS) {
		const probability = picked[field];
		if (facts[field] !== undefined && probability !== undefined) {
			confidence[field] = probability;
		}
	}
	if (facts.origin && picked.region !== undefined) {
		confidence.origin = picked.region;
	}
	// One probability per stored note, index-aligned with pageFacts.tastingNotes.
	// A candidate is a fixed point of the verifier, so every stored note is a
	// candidate by spelling; the array is left off if one is not.
	if (facts.tastingNotes !== undefined) {
		const byNote = new Map(
			topNotes.map((item) => [item.note.toLowerCase(), item.probability])
		);
		const aligned = facts.tastingNotes.map((note) =>
			byNote.get(note.toLowerCase())
		);
		if (aligned.every((p): p is number => p !== undefined)) {
			confidence.tastingNotes = aligned;
		}
	}
	// The trace's view of the line picks: every field, whether Jev picked a
	// line, the hatch, or answered out of protocol (no line, not kept).
	const tracePicks: TraceDraft["picks"] = CHOICE_FIELDS.map(([field]) => {
		const chosen = chosenByField[field] ?? null;
		const cut = facts[field];
		if (chosen === null) {
			return { field, kept: false };
		}
		const probability = pickProbability(chosen);
		const second = runnerUp(chosen.probabilities, chosen.choice);
		return {
			field,
			kept:
				cut !== undefined || (field === "region" && facts.origin !== undefined),
			...(field === "region" && facts.origin ? { origin: facts.origin } : {}),
			...(cut === undefined ? {} : { cut }),
			...(chosen.choice === NONE_OPTION ? {} : { line: chosen.choice }),
			...(probability === undefined ? {} : { probability }),
			...(second === null ? {} : { runnerUp: second }),
		};
	});
	const canonicalRead = canonicalFromAnswers(answers);
	return {
		canonical: canonicalRead.canonical,
		canonicalConfidence: canonicalRead.canonicalConfidence,
		confidence,
		facts,
		sentences: keptSentences,
		trace: {
			canonical: canonicalRead.trace,
			...(producerChecks.length ? { producerCandidates: producerChecks } : {}),
			notes: traceNotes(answers, elements, facts.tastingNotes ?? []),
			picks: tracePicks,
			sentences: sentenceNouls.map(({ probability, sentence }) => ({
				kept: keptSentences.includes(sentence),
				probability,
				sentence,
			})),
		},
	};
};

export const requestResultValidator = v.union(
	v.literal("started"),
	// Nothing more to read: the lot has its facts, has had MAX_PAGE_READS
	// reads, or a read is in flight or inside the retry window.
	v.literal("known"),
	v.literal("limited"),
	// No such lot, or nothing to read (archived, no shop URL).
	v.literal("none")
);

/**
 * The stamp-then-schedule step every read goes through: `copyFetchedAt`
 * is set now, so another viewer or the sweep sees the lot inside the retry
 * window and does not read it twice, and the scrape is scheduled
 * `delayMs` out.
 */
const scheduleRead = async (
	ctx: MutationCtx,
	product: Pick<Doc<"products">, "_id" | "name">,
	url: string,
	now: number,
	delayMs: number
): Promise<void> => {
	await ctx.db.patch("products", product._id, { copyFetchedAt: now });
	await ctx.scheduler.runAfter(delayMs, internal.pageFacts.scrape, {
		name: product.name,
		productId: product._id,
		url,
	});
};

/**
 * The lot page's ask. Idempotent under concurrent viewers: the first request
 * stamps `copyFetchedAt`, so the rest see "known" and wait on the same
 * reactive query. No identity needed: the page is public and the limiter is
 * the guard.
 */
export const request = mutation({
	args: { lotId: v.string() },
	handler: async (ctx, args) => {
		if (isReadOnly() || isDemo()) {
			return "none";
		}
		const productId = ctx.db.normalizeId("products", args.lotId);
		if (productId === null) {
			return "none";
		}
		const product = await ctx.db.get("products", productId);
		if (product === null || product.status !== "current") {
			return "none";
		}
		if (!needsPageFacts(product, Date.now())) {
			return "known";
		}
		const roaster = await ctx.db.get("roasters", product.roasterId);
		const url = roaster === null ? null : lotShopUrl(roaster, product);
		if (url === null) {
			return "none";
		}
		const quota = await limiter.limit(ctx, "pageFacts");
		if (!quota.ok) {
			return "limited";
		}
		await scheduleRead(ctx, product, url, Date.now(), 0);
		return "started";
	},
	returns: requestResultValidator,
});

/**
 * The crawl-end sweep (ADR-0008): every current lot of the roaster that is
 * still missing a page fact after the feed merge, is under the read cap,
 * was not tried inside the retry window, and has a shop URL gets stamped
 * and one scheduled read, up to PAGE_SWEEP_PER_CRAWL per crawl. Same
 * stamp-then-schedule as `request`, so a viewer's ask and the sweep never
 * read the same lot twice. Returns how many reads it scheduled.
 */
export const sweep = internalMutation({
	args: { roasterId: v.id("roasters") },
	handler: async (ctx, args) => {
		const roaster = await ctx.db.get("roasters", args.roasterId);
		if (roaster === null) {
			return 0;
		}
		const now = Date.now();
		const lots = await ctx.db
			.query("products")
			.withIndex("by_roaster_and_status_and_last_seen_at", (q) =>
				q.eq("roasterId", args.roasterId).eq("status", "current")
			)
			.order("desc")
			.take(PAGE_SWEEP_SCAN_LIMIT);
		// A lot without a shop URL can never be read, so it is dropped before
		// the slice rather than holding one of the crawl's slots every time.
		// So is a sold-out lot: a feed that keeps years of sold-out lots
		// current (Sey: 874 of 881) would otherwise put its few purchasable
		// lots behind hours of archive pages, and its facts wait until a size
		// is purchasable again. A lot with no rollup yet has not been judged.
		const due: { lot: Doc<"products">; url: string }[] = [];
		for (const lot of lots) {
			const url = lotShopUrl(roaster, lot);
			if (
				url !== null &&
				lot.anyAvailable !== false &&
				needsPageFacts(lot, now)
			) {
				due.push({ lot, url });
			}
		}
		let scheduled = 0;
		for (const { lot, url } of due.slice(0, PAGE_SWEEP_PER_CRAWL)) {
			// oxlint-disable-next-line no-await-in-loop -- sequential on purpose: the stamp and the schedule are one step per lot, and the spacing is the lot's position in the sweep
			await scheduleRead(ctx, lot, url, now, scheduled * PAGE_SWEEP_SPACING_MS);
			scheduled += 1;
		}
		return scheduled;
	},
	returns: v.number(),
});

/**
 * An extractor fix is a catalog correction (ADR-0008): a lot read once is
 * not read again until its window passes, and a lot at the cap never is.
 * This is the hand that makes the correction now: the roaster's current
 * lots lose their read count and stamp, so the next sweep treats them as
 * never read, and with `clearFacts` the stored page facts go too (for a
 * read that stored another coffee's notes). Returns how many lots changed.
 * Run by hand from the CLI; nothing schedules it.
 */
export const resetReads = internalMutation({
	args: { clearFacts: v.optional(v.boolean()), roasterId: v.id("roasters") },
	handler: async (ctx, args) => {
		const lots = await ctx.db
			.query("products")
			.withIndex("by_roaster_and_status_and_last_seen_at", (q) =>
				q.eq("roasterId", args.roasterId).eq("status", "current")
			)
			.take(PAGE_SWEEP_SCAN_LIMIT);
		let changed = 0;
		for (const lot of lots) {
			const clearFacts =
				args.clearFacts === true && lot.pageFacts !== undefined;
			if (
				lot.pageReads === undefined &&
				lot.copyFetchedAt === undefined &&
				!clearFacts
			) {
				continue;
			}
			// oxlint-disable-next-line no-await-in-loop -- one patch per lot inside one transaction
			await ctx.db.patch("products", lot._id, {
				copyFetchedAt: undefined,
				pageReads: undefined,
				...(clearFacts ? { pageFacts: undefined } : {}),
			});
			changed += 1;
		}
		return changed;
	},
	returns: v.number(),
});

/** What one page read yields: facts for the product, sentences for evidence. */
export interface PageRead {
	/** The closed facts as vocabulary enums, `not_stated` already dropped. */
	canonical: CanonicalFacts;
	/** Jev's probability for the chosen option, per canonical fact. */
	canonicalConfidence: CanonicalFactConfidence;
	/** Jev's probability for the picked line, per stored fact. */
	confidence: PageFactConfidence;
	facts: PageFacts;
	/** Whether Jev answered, was never asked for want of a key, or did not answer. */
	jev: JevStatus;
	/** The page as block text: the rendered or the served HTML, reduced. */
	pageText: string;
	/** Description sentences Jev approved, in page order. */
	sentences: string[];
	/** The read's evidence and verdicts (ADR-0018); the caller writes it. */
	trace: TraceDraft;
}

/** The page text and where it came from. */
interface PageSource {
	source: TraceSource;
	text: string;
}

const TRAILING_SLASHES = /\/+$/u;
/** The apex and its www host are the same shop (Sey answers from www). */
const WWW_PREFIX = /^www\./iu;
/** A Shopify product page; a renamed handle 301s here from the old one. */
const PRODUCT_PATH = /^\/products\/[^/]+$/u;

/**
 * Whether the page the shop answered with is the lot's page: the same shop
 * (host, ignoring a leading www and an http to https upgrade) and either
 * the same path (query string and trailing slash ignored) or another
 * product path, which is how Shopify answers a renamed handle. A shop that
 * 301s a dead handle to its collection page answers 200 with HTML, and
 * that must not be read as the lot's page.
 */
export const samePage = (requested: string, answered: string): boolean => {
	let asked: URL;
	let got: URL;
	try {
		asked = new URL(requested);
		got = new URL(answered);
	} catch {
		return false;
	}
	const upgraded = asked.protocol === "http:" && got.protocol === "https:";
	const sameShop =
		asked.host.replace(WWW_PREFIX, "") === got.host.replace(WWW_PREFIX, "") &&
		(asked.protocol === got.protocol || upgraded);
	const askedPath = asked.pathname.replace(TRAILING_SLASHES, "");
	const gotPath = got.pathname.replace(TRAILING_SLASHES, "");
	const renamedProduct =
		PRODUCT_PATH.test(askedPath) && PRODUCT_PATH.test(gotPath);
	return sameShop && (askedPath === gotPath || renamedProduct);
};

/**
 * The product page's text from the shop itself, the fallback when
 * Firecrawl cannot answer: one plain request, no credit. Null when the
 * shop errors, times out, redirects to another page, serves something
 * other than HTML, fails mid-body, or serves a script shell.
 */
const fetchPageText = async (url: string): Promise<string | null> => {
	try {
		const response = await fetch(url, {
			headers: PAGE_FETCH_HEADERS,
			signal: AbortSignal.timeout(PAGE_FETCH_TIMEOUT_MS),
		});
		// A Response built by hand reports "" as its url; only a real
		// redirect target can differ from what was asked for.
		const answered = response.url === "" ? url : response.url;
		if (
			!response.ok ||
			!samePage(url, answered) ||
			!(response.headers.get("content-type") ?? "").includes("text/html")
		) {
			return null;
		}
		return pageTextFromHtml(await response.text());
	} catch {
		return null;
	}
};

/**
 * The page as Firecrawl renders it, reduced by the same reducer as the
 * shop's own page (one credit, cached a day). Null when Firecrawl saw
 * another page or a non-200 answer, or when the rendered page is a shell.
 * Throws Firecrawl's own errors, its 429 among them.
 */
const scrapePageText = async (
	ctx: ActionCtx,
	url: string
): Promise<string | null> => {
	const page = await firecrawl.scrape(ctx, url, {
		formats: ["html"],
		maxAge: PAGE_FACTS_MAX_AGE_MS,
		onlyMainContent: true,
		timeout: 30_000,
	});
	const { metadata } = page;
	if (metadata?.statusCode !== 200 || metadata.sourceURL !== url) {
		return null;
	}
	return pageTextFromHtml(page.html ?? "");
};

/**
 * The page text: Firecrawl's rendered page first (ADR-0010), the shop's
 * own page when Firecrawl cannot answer. A Firecrawl 429 the shop cannot
 * cover is a deferral, retried after Firecrawl's minute: the page was never
 * asked. Throws when the page is unavailable both ways.
 */
const readPage = async (ctx: ActionCtx, url: string): Promise<PageSource> => {
	let rendered: string | null;
	try {
		rendered = await scrapePageText(ctx, url);
	} catch (error) {
		const plain = await fetchPageText(url);
		if (plain !== null) {
			return { source: "plain", text: plain };
		}
		if (isRateLimited(error)) {
			throw new ReadDeferredError(MINUTE);
		}
		throw error;
	}
	if (rendered !== null) {
		return { source: "firecrawl", text: rendered };
	}
	const plain = await fetchPageText(url);
	if (plain === null) {
		throw new Error("Source page unavailable");
	}
	return { source: "plain", text: plain };
};

/** How a read takes its slot in the deployment's Firecrawl budget. */
export interface BudgetOptions {
	/** Reserve the next free slot when the budget is spent, so the deferral runs there. */
	reserve?: boolean;
	/** The slot is already held (an earlier deferral reserved it): read without taking another. */
	reserved?: boolean;
}

/**
 * The page text within the deployment's Firecrawl budget. When the minute's
 * budget is spent, the read tries the shop's own page, which costs nothing,
 * and only then defers; the deferral says when the budget has room. A read
 * asked to reserve holds that slot, taken in a second limiter call so a
 * page the shop covered never spends one. A read holding a slot spends no
 * token and keeps the slot through a Firecrawl 429, since the page was not
 * asked.
 */
const readPageWithinBudget = async (
	ctx: ActionCtx,
	url: string,
	{ reserve = false, reserved = false }: BudgetOptions
): Promise<PageSource> => {
	if (reserved) {
		try {
			return await readPage(ctx, url);
		} catch (error) {
			throw error instanceof ReadDeferredError
				? new ReadDeferredError(error.retryAfter, true)
				: error;
		}
	}
	const budget = await limiter.limit(ctx, "firecrawlReads");
	if (budget.ok) {
		return await readPage(ctx, url);
	}
	const plain = await fetchPageText(url);
	if (plain !== null) {
		return { source: "plain", text: plain };
	}
	if (!reserve) {
		throw new ReadDeferredError(budget.retryAfter);
	}
	const slot = await limiter.limit(ctx, "firecrawlReads", { reserve: true });
	throw new ReadDeferredError(slot.retryAfter ?? budget.retryAfter, true);
};

/**
 * One product page and one Jev request, verified. The page is Firecrawl's
 * rendered page (ADR-0010), else the shop's own when Firecrawl cannot
 * answer, within the deployment's read budget. Shared by the scheduled
 * scrape and the recommendation worker so both write the same thing.
 * `known` is the catalog copy the evidence must be new against (empty for
 * the lot-page ask). Throws when the page is unavailable both ways, and a
 * ReadDeferredError when it was never asked; the caller decides what each
 * means for it. `name` is the lot's name as the catalog has it; every Jev
 * question names the coffee with it. `onStage` is told when the Jev request
 * starts and when the cut starts, so a workbench run can show the stage in
 * flight; the production callers pass nothing and pay nothing.
 *
 * The read times its page and Jev stages and returns the trace draft
 * (ADR-0018) beside the facts. It writes nothing itself: the caller
 * records the trace with the outcome only it knows.
 */
export const readPageFacts = async (
	ctx: ActionCtx,
	url: string,
	known = "",
	name = "",
	budget: BudgetOptions = {},
	onStage?: (stage: RunStage) => Promise<void>
): Promise<PageRead> => {
	const pageStart = Date.now();
	const page = await readPageWithinBudget(ctx, url, budget);
	const pageMs = Date.now() - pageStart;
	const read = await extractPageFacts({
		apiKey: env.TYPESAFE_API_KEY,
		known,
		name,
		onStage,
		pageText: page.text,
		url,
	});
	read.trace.source = page.source;
	read.trace.stages.page = pageMs;
	return read;
};

/** Production extraction after fetching, also used to evaluate saved page text. */
export const extractPageFacts = async ({
	apiKey,
	known = "",
	name,
	onStage,
	pageText,
	url,
}: {
	apiKey: string | undefined;
	known?: string;
	name: string;
	onStage?: (stage: RunStage) => Promise<void>;
	pageText: string;
	url: string;
}): Promise<PageRead> => {
	const trace: TraceDraft = {
		...emptyTraceDraft(),
		pageChars: pageText.length,
	};
	const empty = (jev: JevStatus): PageRead => ({
		canonical: {},
		canonicalConfidence: {},
		confidence: {},
		facts: {},
		jev,
		pageText,
		sentences: [],
		trace,
	});
	// Without the key the read still succeeds: the lot keeps its attempt
	// stamp, the passages fall back to the regex path, and the next read
	// after the retry window picks the Jev path up once the key is set.
	if (apiKey === undefined || apiKey === "") {
		return empty("no_key");
	}
	if (pageText === "") {
		return empty("unreachable");
	}
	const head = pageHead(pageText, name);
	const elements = pageElements(head);
	const producers = producerCandidates(name, head);
	const sentenceSpans = sentenceCandidates(pageText, known);
	const questions = pageJevQuestions(elements, sentenceSpans, name, producers);
	trace.questionCount = Object.keys(questions).length;
	trace.optionCount = choiceOptions(elements).length;
	await onStage?.("jev");
	const jevStart = Date.now();
	const answer = await askJev(
		apiKey,
		`pageFacts ${url}`,
		pageJevState(pageText, name),
		questions
	);
	trace.stages.jev = Date.now() - jevStart;
	if (answer === null) {
		return empty("unreachable");
	}
	trace.model = answer.model;
	if (answer.model !== JEV_MODEL) {
		console.warn(
			`jev pageFacts ${url}: answered by ${answer.model}, pinned ${JEV_MODEL}`
		);
	}
	await onStage?.("cut");
	const { trace: verdicts, ...picks } = picksFromAnswers(
		answer.answers,
		elements,
		sentenceSpans,
		producers
	);
	return {
		...picks,
		jev: "answered",
		pageText,
		trace: { ...trace, ...verdicts },
	};
};

/** What a read that reached its end says about itself, for the trace row. */
export const readOutcome = (read: PageRead): TraceOutcome =>
	read.jev === "no_key" ? "no_key" : "read";

/** One line for the trace's `error` field. */
export const errorText = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** The read's stored half: what `store` takes, less the product id. */
export const storeArgs = (
	read: PageRead
): Pick<
	PageRead,
	"canonical" | "canonicalConfidence" | "confidence" | "facts"
> => ({
	canonical: read.canonical,
	canonicalConfidence: read.canonicalConfidence,
	confidence: read.confidence,
	facts: read.facts,
});

/**
 * The confidence map after a read: a field the read stored takes the
 * read's probability (or none, so an earlier read's never sits beside a
 * value it did not pick); a field an earlier read stored keeps its own.
 */
const mergeConfidence = <T extends Record<string, unknown>>(
	previous: T | undefined,
	stored: Record<string, unknown>,
	confidence: T | undefined
): T => {
	const kept = Object.entries(previous ?? {}).filter(
		([field]) => !(field in stored)
	);
	return { ...Object.fromEntries(kept), ...confidence } as T;
};

/** The bookkeeping every read outcome writes: the stamp and the counter. */
const attemptPatch = (
	product: Doc<"products">
): { copyFetchedAt: number; pageReads: number } => ({
	copyFetchedAt: Date.now(),
	pageReads: (product.pageReads ?? 0) + 1,
});

export const scrape = internalAction({
	// `name`, `deferrals` and `reserved` are optional so reads scheduled
	// before they existed still run.
	args: {
		/** Times this read has already been put off; bounds the deferrals. */
		deferrals: v.optional(v.number()),
		name: v.optional(v.string()),
		productId: v.id("products"),
		/** An earlier deferral reserved this read's budget slot. */
		reserved: v.optional(v.boolean()),
		url: v.string(),
	},
	handler: async (ctx, args) => {
		let read: PageRead;
		const deferrals = args.deferrals ?? 0;
		// A read at the cap must not hold a slot it will never run in.
		const mayDefer = deferrals < MAX_READ_DEFERRALS;
		const startedAt = Date.now();
		// The trace is written once per read, when the read ends (ADR-0018):
		// a deferral that runs again is not an end, so the tail is not five
		// rows of waiting per lot.
		const traceBase = {
			...(deferrals === 0 ? {} : { deferrals }),
			name: args.name ?? "",
			productId: args.productId,
			startedAt,
			url: args.url,
		};
		try {
			read = await readPageFacts(ctx, args.url, "", args.name ?? "", {
				reserve: mayDefer,
				reserved: args.reserved,
			});
		} catch (error) {
			// A deferred read never reached the page: the stamp from the
			// schedule stands and the try does not spend one of the lot's
			// MAX_PAGE_READS. It runs again when the limiter says it can, a
			// bounded number of times; past that the lot waits for its window.
			if (error instanceof ReadDeferredError) {
				if (mayDefer) {
					await ctx.scheduler.runAfter(
						error.retryAfter,
						internal.pageFacts.scrape,
						{ ...args, deferrals: deferrals + 1, reserved: error.reserved }
					);
					return null;
				}
				await ctx.runMutation(internal.nerdStuff.recordTrace, {
					...emptyTraceDraft(),
					...traceBase,
					finishedAt: Date.now(),
					outcome: "deferred",
				});
				return null;
			}
			// Nothing is stored for a page that could not be read, but the
			// attempt counts: the lot is retried after the window until the
			// read cap, not forever.
			await ctx.runMutation(internal.pageFacts.recordFailedRead, {
				productId: args.productId,
			});
			await ctx.runMutation(internal.nerdStuff.recordTrace, {
				...emptyTraceDraft(),
				...traceBase,
				error: errorText(error),
				finishedAt: Date.now(),
				outcome: "failed",
			});
			return null;
		}
		await ctx.runMutation(internal.pageFacts.store, {
			...storeArgs(read),
			productId: args.productId,
		});
		// After the store, so a trace never claims a store that did not happen.
		await ctx.runMutation(internal.nerdStuff.recordTrace, {
			...read.trace,
			...traceBase,
			...(read.jev === "unreachable" ? { error: "Jev did not answer" } : {}),
			finishedAt: Date.now(),
			outcome: readOutcome(read),
		});
		return null;
	},
	returns: v.null(),
});

/**
 * Store what the page said. The attempt is stamped and counted whatever it
 * found; facts it found are merged over the ones an earlier read stored,
 * so a second read adds fields without dropping the first read's. A lot is
 * asked again after PAGE_FACTS_RETRY_MS while a field is still missing,
 * up to MAX_PAGE_READS times. Never touches a feed column.
 */
export const store = internalMutation({
	args: {
		// Everything but the facts is optional so reads scheduled before a
		// field existed still store.
		canonical: v.optional(canonicalFactsValidator),
		canonicalConfidence: v.optional(canonicalFactConfidenceValidator),
		confidence: v.optional(pageFactConfidenceValidator),
		facts: pageFactsValidator,
		productId: v.id("products"),
	},
	handler: async (ctx, args) => {
		const product = await ctx.db.get("products", args.productId);
		if (product === null) {
			return null;
		}
		const canonical = args.canonical ?? {};
		const previous = { ...product.pageFacts };
		const previousConfidence = { ...product.pageFactConfidence };
		if (args.facts.producers) {
			delete previous.producer;
			delete previousConfidence.producer;
		} else if (args.facts.producer) {
			delete previous.producers;
			delete previousConfidence.producers;
		}
		await ctx.db.patch("products", args.productId, {
			...attemptPatch(product),
			// Each map is patched only when its facts are, and its confidence
			// follows its facts (mergeConfidence).
			...(Object.keys(args.facts).length === 0
				? {}
				: {
						pageFactConfidence: mergeConfidence(
							previousConfidence,
							args.facts,
							args.confidence
						),
						pageFacts: { ...previous, ...args.facts },
					}),
			...(Object.keys(canonical).length === 0
				? {}
				: {
						canonicalFactConfidence: mergeConfidence(
							product.canonicalFactConfidence,
							canonical,
							args.canonicalConfidence
						),
						canonicalFacts: { ...product.canonicalFacts, ...canonical },
					}),
		});
		return null;
	},
	returns: v.null(),
});

/**
 * A page that could not be read either way still counts as an attempt, so
 * a lot whose page is gone or challenges the crawler stops at the read cap
 * instead of retrying daily forever. Never touches a feed column.
 */
export const recordFailedRead = internalMutation({
	args: { productId: v.id("products") },
	handler: async (ctx, args) => {
		const product = await ctx.db.get("products", args.productId);
		if (product === null) {
			return null;
		}
		await ctx.db.patch("products", args.productId, attemptPatch(product));
		return null;
	},
	returns: v.null(),
});
