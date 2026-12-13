// The roaster's facts about a lot (ADR-0005): one shape per field, shared by
// the feed path (extraction.ts) and the page path (pageFacts.ts), so a
// `process` from a tag and a `process` from a scraped page pass the same
// gate. Pure: nothing here touches ctx. Process and roast level shapes stay
// in extraction.ts with their vocabularies; this module owns the rest.

import type { Infer } from "convex/values";
import { v } from "convex/values";

import {
	ALTITUDE_BAND_OPTIONS,
	ORIGIN_COUNTRIES,
	ORIGIN_COUNTRY_OPTIONS,
	optionLabel,
	PROCESS_FAMILY_OPTIONS,
	ROAST_LEVEL_BAND_OPTIONS,
} from "./factVocabulary";

/**
 * Facts read off the roaster's rendered product page, owned by the page
 * scrape. The feed write never touches this object, so the next hourly crawl
 * cannot clear what the page said (audit D13).
 */
export const pageFactsValidator = v.object({
	origin: v.optional(v.string()),
	elevation: v.optional(v.string()),
	process: v.optional(v.string()),
	producer: v.optional(v.string()),
	producers: v.optional(v.array(v.string())),
	region: v.optional(v.string()),
	roastLevel: v.optional(v.string()),
	tastingNotes: v.optional(v.array(v.string())),
	variety: v.optional(v.string()),
});
export type PageFacts = Infer<typeof pageFactsValidator>;

/**
 * Jev's probability for the line it picked per page fact, kept only beside
 * a stored fact (a field the cut and the verifier dropped keeps none). It is
 * Jev's certainty that the line is the right line, before the cut and the
 * verifier; not that the cut value is right. Sibling of `pageFacts`, so
 * every reader of the facts stays untouched. Tasting notes get an
 * index-aligned array, one probability per stored note.
 */
export const pageFactConfidenceValidator = v.object({
	origin: v.optional(v.number()),
	elevation: v.optional(v.number()),
	process: v.optional(v.number()),
	producer: v.optional(v.number()),
	producers: v.optional(v.array(v.number())),
	region: v.optional(v.number()),
	roastLevel: v.optional(v.number()),
	tastingNotes: v.optional(v.array(v.number())),
	variety: v.optional(v.number()),
});
export type PageFactConfidence = Infer<typeof pageFactConfidenceValidator>;

/** A union of one literal per option key, so the stored field is the vocabulary's type. */
const optionUnion = <const T extends readonly [string, string, ...string[]]>(
	options: T
) =>
	v.union(
		...(options.map((option) => v.literal(option)) as {
			[K in keyof T]: ReturnType<typeof v.literal<T[K]>>;
		})
	);

/**
 * The canonical facts (ADR-0010, amended 2026-09-21): one enum per closed
 * field, chosen by Jev from factVocabulary's lists in the same request as
 * the line picks. `not_stated` is never stored; it leaves the field unset.
 * The verbatim page fact stays the display value; this is what a filter or
 * the recommendation prompt relies on.
 */
export const canonicalFactsValidator = v.object({
	altitudeBand: v.optional(optionUnion(ALTITUDE_BAND_OPTIONS)),
	originCountry: v.optional(optionUnion(ORIGIN_COUNTRY_OPTIONS)),
	processFamily: v.optional(optionUnion(PROCESS_FAMILY_OPTIONS)),
	roastLevelBand: v.optional(optionUnion(ROAST_LEVEL_BAND_OPTIONS)),
});
export type CanonicalFacts = Infer<typeof canonicalFactsValidator>;

/** Jev's probability for the chosen option, per stored canonical fact. */
export const canonicalFactConfidenceValidator = v.object({
	altitudeBand: v.optional(v.number()),
	originCountry: v.optional(v.number()),
	processFamily: v.optional(v.number()),
	roastLevelBand: v.optional(v.number()),
});
export type CanonicalFactConfidence = Infer<
	typeof canonicalFactConfidenceValidator
>;

/** The canonical facts on a stored product, empty when the page has not been read. */
export const canonicalOf = (product: {
	canonicalFacts?: CanonicalFacts;
}): CanonicalFacts => product.canonicalFacts ?? {};

/** A lot has at most this many descriptors; the rest is prose. */
export const MAX_NOTES = 8;
/** "bittersweet chocolate" is a note; "this classic Dark Roast tastes" is not. */
export const MAX_NOTE_WORDS = 4;
export const MAX_NOTE_LENGTH = 60;
const MAX_FACT_LENGTH = 80;
const MAX_VARIETY_WORDS = 6;
const MAX_REGION_WORDS = 5;
const MAX_PRODUCER_WORDS = 8;

/** A page read that left facts missing is repeated no sooner than this. */
export const PAGE_FACTS_RETRY_MS = 24 * 60 * 60 * 1000;
/**
 * Reads one lot gets before it is left as it is (ADR-0008 amendment). A
 * page that stated nothing three times apart will not state it on the
 * fourth; the cap is what stops a noteless catalog (Heart, East Pole) from
 * costing one Jev request per lot per day forever.
 */
export const MAX_PAGE_READS = 3;

/** Lower-case letters and digits with single spaces: the verbatim-check form. */
export const normalizeText = (text: string): string =>
	text
		.toLowerCase()
		.replaceAll(/[^\p{L}\p{N}]+/gu, " ")
		.trim();

const wordCount = (text: string): number => text.split(/\s+/u).length;

/** Placeholders an extractor or a roaster writes for "no value". */
const NOT_A_VALUE =
	/^(?:not\s+(?:specified|available|listed|stated)|n\/?a|none|unknown|tbd|varied|various(?:\s+\p{L}+)?|blend)$/iu;

const cleanFact = (raw: string): string | null => {
	const text = raw.trim().replaceAll(/\s+/gu, " ").replace(/\.$/u, "");
	return text === "" || text.length > MAX_FACT_LENGTH || NOT_A_VALUE.test(text)
		? null
		: text;
};

/** An Oxford ", &" or ", and" is one separator, so "& black tea" is never a part. */
export const NOTE_SEPARATOR =
	/\s*(?:,\s*(?:&|and\b)|,|;|•|·|\||\/|\s[-–—]\s|\s\+\s|\s&\s|\band\b)\s*/iu;
const NOTE_LEAD_IN =
	/^(?:(?:with\s+)?(?:notes?|flavou?rs?|hints?|aromas?)\s+of|tastes?\s+(?:of|like)|(?:a|an|the)\s+)+/iu;
const NOTE_SHAPE = /^[\p{L}\p{N}][\p{L}\p{N}\s'’-]*$/u;
const TRAILING_PUNCTUATION = /[.!,;:]+$/u;

/**
 * One descriptor: a lead-in ("notes of", "a") and trailing punctuation
 * stripped, then one to four words of letters. Anything sentence-shaped is
 * dropped, never stored as a note.
 */
export const verifyNote = (raw: string): string | null => {
	const text = raw
		.trim()
		.replace(NOTE_LEAD_IN, "")
		.replace(TRAILING_PUNCTUATION, "")
		.trim();
	if (
		text === "" ||
		text.length > MAX_NOTE_LENGTH ||
		!NOTE_SHAPE.test(text) ||
		wordCount(text) > MAX_NOTE_WORDS
	) {
		return null;
	}
	return text;
};

const pushDistinct = (into: string[], value: string, max: number): void => {
	if (
		into.length < max &&
		!into.some((seen) => seen.toLowerCase() === value.toLowerCase())
	) {
		into.push(value);
	}
};

/**
 * A descriptor clause ("peach, melon, and red tea", "Cherry Cola - Dried Fig",
 * "Prunes • Fig Danish • Nutmeg") as a list, each item through verifyNote.
 * A swallowed clause ("..., this classic Dark Roast tastes great") fails the
 * word cap and drops out, which is the D3 fix at the store boundary.
 */
export const splitNotes = (clause: string): string[] => {
	const notes: string[] = [];
	for (const part of clause.split(NOTE_SEPARATOR)) {
		const note = verifyNote(part);
		if (note !== null) {
			pushDistinct(notes, note, MAX_NOTES);
		}
	}
	return notes;
};

/** Verified notes from a list the page extraction returned. */
export const verifyNotes = (values: readonly string[]): string[] => {
	const notes: string[] = [];
	for (const value of values) {
		const note = verifyNote(value);
		if (note !== null) {
			pushDistinct(notes, note, MAX_NOTES);
		}
	}
	return notes;
};

/** `roasterNotes` on a stored product, empty when unset. */
export const notesList = (value?: string[]): string[] => value ?? [];

/** The notes as one display string, or null when there are none. */
export const joinNotes = (value?: string[]): string | null => {
	const notes = notesList(value);
	return notes.length === 0 ? null : notes.join(", ");
};

const ELEVATION =
	/^~?\s*\d[\d,.]*(?:\s*(?:-|–|—|to)\s*\d[\d,.]*)?\s*(?:masl|mamsl|fasl|(?:m|meters|metres|ft|feet)(?: above sea level)?)\b\.?$/iu;

/** "1800 MASL", "1,600 - 1,800 masl", "1500-1730masl", "1600 - 1700 m". */
export const verifyElevation = (raw: string): string | null => {
	const text = cleanFact(raw);
	return text !== null && ELEVATION.test(text) ? text : null;
};

const VARIETY_SHAPE = /^[\p{L}\p{N}][\p{L}\p{N}\s,&/'’-]*$/u;

/** "Heirloom", "SL28, SL34, Ruiru 11", "Pink Bourbon"; not a sentence. */
export const verifyVariety = (raw: string): string | null => {
	const text = cleanFact(raw);
	if (
		text === null ||
		!VARIETY_SHAPE.test(text) ||
		wordCount(text) > MAX_VARIETY_WORDS
	) {
		return null;
	}
	return text;
};

const PLACE_SHAPE = /^[\p{L}][\p{L}\s,.'’()-]*$/u;

/** A place name a few words long: "Chinacla, La Paz", "Gedeb", "Huila". */
export const verifyRegion = (raw: string): string | null => {
	const text = cleanFact(raw);
	if (
		text === null ||
		/^(?:origins?|regions?|location|country|growing region)$/iu.test(text) ||
		!PLACE_SHAPE.test(text) ||
		wordCount(text) > MAX_REGION_WORDS
	) {
		return null;
	}
	return text;
};

const PRODUCER_SHAPE = /^[\p{L}\p{N}][\p{L}\p{N}\s,&'’()-]*\.?$/u;
const PRODUCER_HEADING =
	/^(?:abstract|overview|description|producer[s]?|farm|origin|region|process|variety|details|washing station|tasting notes|coffee information)$/iu;
const ARTICLE_START = /^(?:a|an|the)\s/iu;
const PRODUCER_FRAGMENT =
	/^(?:(?:producers?|farmers?|growers?) (?:in|of|from|at)\b|(?:multiple|several|various) (?:farms|producers|growers)|association$|(?:and|at|in|from)\s)/iu;

/**
 * A name, up to eight words, no sentence punctuation, not opening with an
 * article ("a small group of producers in San Agustín, Huila" is prose).
 */
export const verifyProducer = (raw: string): string | null => {
	const text = cleanFact(raw);
	if (
		text === null ||
		!PRODUCER_SHAPE.test(text) ||
		PRODUCER_HEADING.test(text) ||
		PRODUCER_FRAGMENT.test(text) ||
		ARTICLE_START.test(text) ||
		wordCount(text) > MAX_PRODUCER_WORDS
	) {
		return null;
	}
	return text;
};

/** The stored fields the merge reads; every one optional on `products`. */
export interface FactSource {
	pageFactConfidence?: PageFactConfidence;
	canonicalFacts?: CanonicalFacts;
	copyFetchedAt?: number;
	description?: string;
	name?: string;
	elevation?: string;
	origin?: string;
	pageFacts?: PageFacts;
	pageReads?: number;
	process?: string;
	producer?: string;
	region?: string;
	roastLevel?: string;
	roasterNotes?: string[];
	variety?: string;
}

export interface LotFacts {
	elevation: string | null;
	notes: string[];
	origin: string | null;
	process: string | null;
	producer: string | null;
	producers?: string[];
	region: string | null;
	roastLevel: string | null;
	variety: string | null;
}

const countryNames = new Set(
	ORIGIN_COUNTRIES.map((key) => optionLabel(key).toLowerCase())
);

// A location line may include both a region and a country. Only split
// whole comma-delimited country names, never a substring of a place.
export const pageLocation = (
	value?: string
): Pick<PageFacts, "origin" | "region"> => {
	if (!value) {
		return {};
	}
	const countries: string[] = [];
	const regions: string[] = [];
	for (const part of value.split(",")) {
		const name = part.trim();
		if (name) {
			const into = countryNames.has(name.toLowerCase()) ? countries : regions;
			into.push(name);
		}
	}
	return {
		...(countries.length ? { origin: countries.join(", ") } : {}),
		...(regions.length ? { region: regions.join(", ") } : {}),
	};
};

// Keep a shared family name intact, e.g. "Pepe & Jose Jijón".
export const splitProducerNames = (value: string) =>
	value.split(/\s*[;|]\s*|\s+\/\s+/u).flatMap((chunk) => {
		const parts = chunk.split(/,\s+|\s+(?:and|&)\s+/iu);
		return parts.every((part) => part.trim().includes(" ")) ? parts : [chunk];
	});

// Keep the original phrases in the trace. A feed clause can end midway
// through a sentence or include the lead-in to the next descriptor.
const displayNotes = (values: string[]) =>
	values.flatMap((value) => {
		const note = value
			.replace(/^(?:with (?:an? )?|ends? with |reminiscent of )/iu, "")
			.replace(/ (?:in the cup|in an? (?:creamy|syrupy))$/iu, "")
			.trim();
		if (
			!note ||
			/^(?:this |in an? |perfect balance of |perfectly balanced$)|['’]s .+ flavo[u]?r$/iu.test(
				note
			)
		) {
			return [];
		}
		return [note];
	});

// Use the page's order and spelling. Reserve room for feed notes before
// adding page-only descriptors so the display cap cannot erase a feed note.
const mergedNotes = (feed: string[] = [], page: string[] = []): string[] => {
	const remaining = new Map<string, string>();
	for (const note of displayNotes(feed)) {
		const key = normalizeText(note);
		if (!remaining.has(key)) {
			remaining.set(key, note);
		}
	}
	const notes = new Map<string, string>();
	for (const note of displayNotes(page)) {
		const key = normalizeText(note);
		if (remaining.has(key) || notes.size + remaining.size < MAX_NOTES) {
			remaining.delete(key);
			notes.set(key, notes.get(key) ?? note);
		}
	}
	return [...notes.values(), ...remaining.values()].slice(0, MAX_NOTES);
};

// A page can add a method or qualify it, but must account for every feed method.
const mergedProcess = (feed?: string, page?: string): string | null => {
	if (!feed || !page) {
		return feed ?? page ?? null;
	}
	const methods = page.split(",").map(normalizeText);
	const original = feed.split(",").map(normalizeText);
	const coversFeed = original.every((term) =>
		methods.some((method) => method === term || method.endsWith(` ${term}`))
	);
	const addsDetail = methods.some((method) => !original.includes(method));
	return coversFeed && addsDetail ? page : feed;
};

const ROAST_LABEL =
	/\broast(?: level)?\s*:\s*(?<level>(?:light|medium|dark)(?:[ -](?:light|medium|dark))?)\b/iu;
const roastKey = (value: string) =>
	normalizeText(value).replace(/ roast$/u, "");

// A stray Light tag can override a labelled Medium roast in Shopify.
const mergedRoast = ({ roastLevel, pageFacts, description }: FactSource) => {
	const page = pageFacts?.roastLevel;
	if (
		page &&
		roastLevel &&
		description &&
		roastKey(page) !== roastKey(roastLevel)
	) {
		const labelled = ROAST_LABEL.exec(description)?.groups?.level;
		if (labelled && roastKey(labelled) === roastKey(page)) {
			return page;
		}
	}
	return roastLevel ?? page ?? null;
};

// Older page reads stored a single name. New reads can add a farm or
// station alongside a feed producer without displacing the feed spelling.
const mergedProducers = (
	product: FactSource,
	origin: string | null,
	region: string | null
) => {
	const page = product.pageFacts;
	const names = product.producer ? splitProducerNames(product.producer) : [];
	const fromPage =
		page?.producers ?? (page?.producer && !names.length ? [page.producer] : []);
	for (const raw of fromPage) {
		const name = raw.replace(/[’']$/u, "");
		if (
			name !== origin &&
			name !== region &&
			verifyProducer(name) !== null &&
			!names.some((existing) => normalizeText(existing) === normalizeText(name))
		) {
			names.push(name);
		}
	}
	return names;
};

// Keep a confidently named cultivar even when it is also the lot title.
const displayVariety = (product: FactSource) => {
	if (product.variety) {
		return product.variety;
	}
	const variety = product.pageFacts?.variety;
	if (!variety || /\bwhole bean\b/iu.test(variety)) {
		return null;
	}
	if (
		variety === product.name &&
		((product.pageFactConfidence?.variety ?? 0) < 0.65 ||
			/\b(?:roast|blend)$/iu.test(variety))
	) {
		return null;
	}
	return variety;
};

/**
 * Shared by lot pages, cards and recommendations. Keep conflicting feed
 * values unless the roaster's copy confirms the page roast.
 */
export const mergedFacts = (product: FactSource): LotFacts => {
	const page: PageFacts = product.pageFacts ?? {};
	// Independent page questions can pick the same line. Keep the evidence
	// in the trace, but avoid assigning a place to the producer too.
	// Older reads stored the whole location line in region.
	const location = pageLocation(
		page.region === product.name ? undefined : page.region
	);
	const origin = product.origin ?? page.origin ?? location.origin ?? null;
	const region =
		product.region ??
		(location.region === origin ? null : location.region) ??
		null;
	const producers = mergedProducers(product, origin, region);
	return {
		elevation: product.elevation ?? page.elevation ?? null,
		notes: mergedNotes(product.roasterNotes, page.tastingNotes),
		origin,
		process: mergedProcess(product.process, page.process),
		producer: producers.join(" · ") || null,
		...(producers.length > 1 ? { producers } : {}),
		region,
		roastLevel: mergedRoast(product),
		variety: displayVariety(product),
	};
};

export const FACT_LABELS = [
	["origin", "Origin"],
	["region", "Region"],
	["process", "Process"],
	["variety", "Variety"],
	["elevation", "Elevation"],
	["producer", "Producer"],
	["roastLevel", "Roast level"],
] as const;

/**
 * The facts as one evidence passage for the recommendation prompt:
 * `Process: Washed. Variety: Heirloom. Tasting notes: a, b, c.` Null when
 * the lot has none. With `canonical`, the canonical origin country and
 * process family fill in where the verbatim field is missing, labelled as
 * what they are.
 */
export const factPassage = (
	facts: LotFacts,
	canonical: CanonicalFacts = {}
): string | null => {
	const parts: string[] = [];
	for (const [key, label] of FACT_LABELS) {
		const value = facts[key];
		if (value !== null) {
			parts.push(`${label}: ${value}.`);
		}
	}
	if (facts.origin === null && canonical.originCountry !== undefined) {
		parts.push(`Origin country: ${optionLabel(canonical.originCountry)}.`);
	}
	if (facts.process === null && canonical.processFamily !== undefined) {
		parts.push(`Process family: ${optionLabel(canonical.processFamily)}.`);
	}
	if (facts.notes.length > 0) {
		parts.push(`Tasting notes: ${facts.notes.join(", ")}.`);
	}
	return parts.length === 0 ? null : parts.join(" ");
};

/**
 * A leading bag size in a variant display name ("2kg / Grind for Pour Over",
 * "250 g - Whole Bean", "12 oz"), with its separator. The weight itself lives
 * on the stored variant (grams); this only splits the grind option off the
 * name, so the size table can show the two axes separately.
 */
const BAG_WEIGHT = String.raw`\d+(?:[.,]\d+)?\s*(?:[x×-]\s*\d+(?:[.,]\d+)?\s*)?(?:kilos?|kg|pounds?|lbs?|ounces?|oz|grams?|gms?|g)\b\.?`;
const BAG_SIZE = String.raw`${BAG_WEIGHT}(?:\s*\(${BAG_WEIGHT}\))?`;
const VARIANT_SIZE_PREFIX = new RegExp(
	String.raw`^${BAG_SIZE}(?:\s*[/–:-]\s*|\s+|$)`,
	"iu"
);
const VARIANT_SIZE_SUFFIX = new RegExp(
	String.raw`\s*[/–:-]\s*${BAG_SIZE}$`,
	"iu"
);

/**
 * The grind axis of a variant name: what the name says beyond its size.
 * "2kg / Grind for Pour Over" is "Grind for Pour Over"; "Whole Bean" is
 * "Whole Bean"; a plain "Default" is no grind axis at all.
 */
export const variantGrind = (name: string): string | null => {
	const text = name.trim();
	const stripped = text
		.replace(VARIANT_SIZE_PREFIX, "")
		.replace(VARIANT_SIZE_SUFFIX, "")
		.trim();
	return stripped === "" || /^(?:default(?: title)?|regular)$/iu.test(stripped)
		? null
		: stripped;
};

/** The feed left the fields a card leans on empty. */
export const isThin = (product: FactSource): boolean => {
	const facts = mergedFacts(product);
	return (
		facts.process === null || facts.variety === null || facts.notes.length === 0
	);
};

/**
 * Whether the page could still add a fact: any field pageFactsValidator
 * carries is empty after the merge. This is the read rule; isThin is the
 * narrower card badge.
 */
export const hasMissingPageFacts = (product: FactSource): boolean => {
	const facts = mergedFacts(product);
	return (
		facts.elevation === null ||
		facts.process === null ||
		facts.producer === null ||
		facts.region === null ||
		facts.roastLevel === null ||
		facts.notes.length === 0 ||
		facts.variety === null
	);
};

/**
 * Whether a look at this lot should read its page (ADR-0005 option C, as
 * ADR-0008's amendment states it): a page fact is still missing after the
 * merge, the lot has been read fewer than MAX_PAGE_READS times, and no
 * attempt sits inside the retry window. Page facts already stored do not
 * settle the lot while another field is still empty.
 */
export const needsPageFacts = (product: FactSource, now: number): boolean => {
	if ((product.pageReads ?? 0) >= MAX_PAGE_READS) {
		return false;
	}
	if (
		product.copyFetchedAt !== undefined &&
		now - product.copyFetchedAt < PAGE_FACTS_RETRY_MS
	) {
		return false;
	}
	return hasMissingPageFacts(product);
};
