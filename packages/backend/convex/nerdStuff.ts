// The /nerd-stuff workbench (ADR-0018): a viewer over the traces every
// page read writes, plus a bounded run loop that reads up to MAX_RUN_LOTS
// of one roaster's lots through the same Firecrawl budget as the sweep and
// records a trace per lot and stores its facts like the sweep would.
// Anyone can view. Starting needs sign-in (or, once appConfig names a
// workbench user, that user) and passes one hourly limiter; a new run
// supersedes the one going, so the owner never waits on a full roaster.

import { HOUR, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, v } from "convex/values";
import type { Infer } from "convex/values";

import { components, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
	internalAction,
	internalMutation,
	internalQuery,
	mutation,
	query,
} from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import {
	classifyLot,
	extractRoasterNotes,
	parseLotAttributes,
} from "./extraction";
import type { LotCopy } from "./extraction";
import { requireUserId } from "./identity";
import { hasMissingPageFacts, joinNotes } from "./lotFacts";
import { lotShopUrl } from "./lotUrl";
import {
	errorText,
	MAX_READ_DEFERRALS,
	PAGE_SWEEP_SPACING_MS,
	ReadDeferredError,
	readOutcome,
	readPageFacts,
	storeArgs,
} from "./pageFacts";
import {
	emptyTraceDraft,
	MAX_RUN_LOTS,
	runStageValidator,
	traceFields,
} from "./pipelineTrace";
import type {
	RunStage,
	traceFeedValidator,
	traceGateValidator,
} from "./pipelineTrace";
import { assertWritable, isDemo } from "./readOnly";
import schema from "./schema";

/**
 * Runs started in an hour, deployment-wide. A loose guard: the workbench
 * is the owner's, and the Firecrawl bucket in readPageFacts is the real
 * limit (a full run is about a minute of it, MAX_RUN_LOTS reads).
 */
export const RUNS_PER_HOUR = 20;
/** A run still going past this is failed by its watchdog. */
export const RUN_TIMEOUT_MS = 15 * 60_000;
/** Traces live this long; the tail is a window, not a log. */
export const TRACE_RETENTION_MS = 3 * 24 * HOUR;
/** Runs live this long. */
export const RUN_RETENTION_MS = 7 * 24 * HOUR;
/** Rows one prune pass deletes before scheduling the next. */
const PRUNE_BATCH = 200;
/** Current lots the picker looks at before choosing MAX_RUN_LOTS. */
const PICK_SCAN_LIMIT = 200;
/** The live tail shows at most this many traces. */
const RECENT_TRACES_CAP = 50;

const limiter = new RateLimiter(components.rateLimiter, {
	nerdStuffGlobal: { kind: "fixed window", period: HOUR, rate: RUNS_PER_HOUR },
});

const runDoc = schema.doc("pipelineRuns");
const traceDoc = schema.doc("pipelineTraces");
const nullableRun = v.union(runDoc, v.null());

/** A settled run no longer needs its watchdog. */
const cancelWatchdog = async (
	ctx: MutationCtx,
	run: Doc<"pipelineRuns">
): Promise<void> => {
	if (run.expireId === undefined) {
		return;
	}
	const scheduled = await ctx.db.system.get(run.expireId);
	if (scheduled?.state.kind === "pending") {
		await ctx.scheduler.cancel(run.expireId);
	}
};

/** The run is still going and its lot in flight is the one at `index`. */
const activeAt = (
	run: Doc<"pipelineRuns"> | null,
	index: number
): run is Doc<"pipelineRuns"> =>
	run !== null && run.status === "running" && run.index === index;

const newestFirst = (a: Doc<"products">, b: Doc<"products">): number =>
	b.firstSeenAt - a.firstSeenAt;

/**
 * The lots one run reads: the roaster's current lots with a shop URL,
 * those still missing a page fact first, then the newest. Returns them in
 * read order, at most MAX_RUN_LOTS.
 */
export const pickLots = (
	roaster: Pick<Doc<"roasters">, "websiteUrl">,
	lots: readonly Doc<"products">[]
): Id<"products">[] => {
	const readable = lots.filter((lot) => lotShopUrl(roaster, lot) !== null);
	const missing = readable.filter((lot) => hasMissingPageFacts(lot));
	const complete = readable.filter((lot) => !hasMissingPageFacts(lot));
	// oxlint-disable-next-line unicorn/no-array-sort -- ES2021 backend; missing and complete are this function's own arrays
	missing.sort(newestFirst);
	// oxlint-disable-next-line unicorn/no-array-sort -- ES2021 backend; see above
	complete.sort(newestFirst);
	return [...missing, ...complete].slice(0, MAX_RUN_LOTS).map((lot) => lot._id);
};

/**
 * Who may start a run: the user appConfig names as the workbench user,
 * or any signed-in user while none is named (dev, tests). There is no
 * admin role in the schema; this key is the plan's stand-in for one.
 */
const requireWorkbenchUser = async (ctx: MutationCtx): Promise<Id<"users">> => {
	const userId = await requireUserId(ctx);
	const config = await ctx.db.query("appConfig").unique();
	const allowed = config?.workbenchUserId;
	if (allowed !== undefined && allowed !== userId) {
		throw new ConvexError("The workbench is the owner's. Watching is open.");
	}
	return userId;
};

/** Name the one user who may start runs. `npx convex run nerdStuff:allowWorkbenchUser '{"email":"..."}'`. */
export const allowWorkbenchUser = internalMutation({
	args: { email: v.string() },
	handler: async (ctx, args) => {
		const user = await ctx.db
			.query("users")
			.withIndex("by_email", (q) => q.eq("email", args.email))
			.unique();
		if (user === null) {
			throw new ConvexError(`No user with email ${args.email}.`);
		}
		const config = await ctx.db.query("appConfig").unique();
		await (config === null
			? ctx.db.insert("appConfig", { workbenchUserId: user._id })
			: ctx.db.patch(config._id, { workbenchUserId: user._id }));
		return user._id;
	},
	returns: v.id("users"),
});

/** The run going now, if any. */
const activeRun = async (
	ctx: MutationCtx
): Promise<Doc<"pipelineRuns"> | null> => {
	const found = await Promise.all(
		(["queued", "running"] as const).map((status) =>
			ctx.db
				.query("pipelineRuns")
				.withIndex("by_status", (q) => q.eq("status", status))
				.first()
		)
	);
	return found.find((run) => run !== null) ?? null;
};

/** End a run that is still going; the loop exits at its next check. */
const settle = async (
	ctx: MutationCtx,
	run: Doc<"pipelineRuns">,
	message: string
): Promise<void> => {
	await ctx.db.patch("pipelineRuns", run._id, {
		currentStage: undefined,
		message,
		status: "stopped",
		updatedAt: Date.now(),
	});
	await cancelWatchdog(ctx, run);
};

/**
 * Start a run over one roaster. The workbench user, one hourly limiter,
 * and a run already going is stopped first: two runs through the one-token
 * Firecrawl bucket would only defer each other, and the owner should not
 * have to wait on a full roaster to look at another.
 */
export const start = mutation({
	args: { roasterId: v.id("roasters") },
	handler: async (ctx, args) => {
		assertWritable();
		const userId = await requireWorkbenchUser(ctx);
		const roaster = await ctx.db.get("roasters", args.roasterId);
		if (roaster === null) {
			throw new ConvexError("No such roaster.");
		}
		const lots = await ctx.db
			.query("products")
			.withIndex("by_roaster_and_status_and_last_seen_at", (q) =>
				q.eq("roasterId", args.roasterId).eq("status", "current")
			)
			.order("desc")
			.take(PICK_SCAN_LIMIT);
		const productIds = pickLots(roaster, lots).slice(
			0,
			isDemo() ? 3 : MAX_RUN_LOTS
		);
		if (productIds.length === 0) {
			throw new ConvexError("This roaster has no current lot with a page.");
		}
		await limiter.limit(ctx, "nerdStuffGlobal", { throws: true });
		const going = await activeRun(ctx);
		if (going !== null) {
			await settle(ctx, going, "superseded");
		}
		const now = Date.now();
		const runId = await ctx.db.insert("pipelineRuns", {
			createdAt: now,
			deferred: 0,
			failed: 0,
			index: 0,
			jevMs: 0,
			jevQuestions: 0,
			jevRequests: 0,
			pageMs: 0,
			productIds,
			read: 0,
			roasterId: args.roasterId,
			status: "running",
			total: productIds.length,
			updatedAt: now,
			userId,
		});
		await ctx.scheduler.runAfter(0, internal.nerdStuff.runLot, {
			index: 0,
			runId,
		});
		const expireId = await ctx.scheduler.runAfter(
			RUN_TIMEOUT_MS,
			internal.nerdStuff.expire,
			{ runId }
		);
		await ctx.db.patch("pipelineRuns", runId, { expireId });
		return runId;
	},
	returns: v.id("pipelineRuns"),
});

/** Stop a run. Its owner only; the loop exits before the next lot. */
export const stop = mutation({
	args: { runId: v.id("pipelineRuns") },
	handler: async (ctx, args) => {
		assertWritable();
		const userId = await requireUserId(ctx);
		const run = await ctx.db.get("pipelineRuns", args.runId);
		if (run === null || run.userId !== userId) {
			throw new ConvexError("Not your run.");
		}
		if (run.status !== "queued" && run.status !== "running") {
			return null;
		}
		await settle(ctx, run, "stopped");
		return null;
	},
	returns: v.null(),
});

/** The watchdog: a run still going at RUN_TIMEOUT_MS has failed. */
export const expire = internalMutation({
	args: { runId: v.id("pipelineRuns") },
	handler: async (ctx, args) => {
		const run = await ctx.db.get("pipelineRuns", args.runId);
		if (run === null || (run.status !== "queued" && run.status !== "running")) {
			return null;
		}
		await ctx.db.patch("pipelineRuns", args.runId, {
			currentStage: undefined,
			message: "timed out",
			status: "failed",
			updatedAt: Date.now(),
		});
		return null;
	},
	returns: v.null(),
});

/** What runLot needs for one lot, in one call: the run, the lot, its roaster, the shadow row. */
export const lotContext = internalQuery({
	args: { index: v.number(), runId: v.id("pipelineRuns") },
	handler: async (ctx, args) => {
		const run = await ctx.db.get("pipelineRuns", args.runId);
		if (!activeAt(run, args.index)) {
			return null;
		}
		const productId = run.productIds[args.index];
		const product =
			productId === undefined ? null : await ctx.db.get("products", productId);
		const roaster = await ctx.db.get("roasters", run.roasterId);
		const shadow =
			product === null
				? null
				: await ctx.db
						.query("lotClassifierShadow")
						.withIndex("by_roaster_and_external_id", (q) =>
							q
								.eq("roasterId", run.roasterId)
								.eq("externalId", product.externalId)
						)
						.unique();
		return { product, roaster, run, shadow };
	},
	returns: v.union(
		v.object({
			product: v.union(schema.doc("products"), v.null()),
			roaster: v.union(schema.doc("roasters"), v.null()),
			run: runDoc,
			shadow: v.union(schema.doc("lotClassifierShadow"), v.null()),
		}),
		v.null()
	),
});

/** The stage in flight, for the stage track. A no-op once the run has left `index`. */
export const setStage = internalMutation({
	args: {
		index: v.number(),
		message: v.optional(v.string()),
		runId: v.id("pipelineRuns"),
		stage: runStageValidator,
	},
	handler: async (ctx, args) => {
		const run = await ctx.db.get("pipelineRuns", args.runId);
		if (!activeAt(run, args.index)) {
			return null;
		}
		const now = Date.now();
		await ctx.db.patch("pipelineRuns", args.runId, {
			currentProductId: run.productIds[args.index],
			currentStage: args.stage,
			message: args.message,
			stageStartedAt: now,
			updatedAt: now,
		});
		return null;
	},
	returns: v.null(),
});

/**
 * The lot is waiting on the budget. The run's `deferred` counts lots that
 * gave up, not waits, so nothing is counted here; the lot's own trace
 * carries how many times it waited.
 */
export const noteDeferral = internalMutation({
	args: { index: v.number(), runId: v.id("pipelineRuns") },
	handler: async (ctx, args) => {
		const run = await ctx.db.get("pipelineRuns", args.runId);
		if (!activeAt(run, args.index)) {
			return null;
		}
		await ctx.db.patch("pipelineRuns", args.runId, {
			currentStage: "page",
			message: "waiting for the Firecrawl budget",
			updatedAt: Date.now(),
		});
		return null;
	},
	returns: v.null(),
});

/**
 * Record one read's trace. Every scheduled read calls this at its end
 * (pageFacts.scrape), so the roaster id is derived from the product when
 * the caller did not have it. With a run id, the run's totals move too,
 * while the run is still running: a read that ends after STOP keeps its
 * trace but does not count, so the totals match the status word.
 */
export const recordTrace = internalMutation({
	args: { ...traceFields, roasterId: v.optional(v.id("roasters")) },
	handler: async (ctx, args) => {
		let { roasterId } = args;
		if (roasterId === undefined) {
			const product = await ctx.db.get("products", args.productId);
			if (product === null) {
				return null;
			}
			({ roasterId } = product);
		}
		const traceId = await ctx.db.insert("pipelineTraces", {
			...args,
			roasterId,
		});
		if (args.runId !== undefined) {
			const run = await ctx.db.get("pipelineRuns", args.runId);
			if (run !== null && run.status === "running") {
				await ctx.db.patch("pipelineRuns", args.runId, {
					deferred: run.deferred + (args.outcome === "deferred" ? 1 : 0),
					failed: run.failed + (args.outcome === "failed" ? 1 : 0),
					jevMs: run.jevMs + (args.stages.jev ?? 0),
					jevQuestions: run.jevQuestions + (args.questionCount ?? 0),
					jevRequests:
						run.jevRequests + (args.stages.jev === undefined ? 0 : 1),
					pageMs: run.pageMs + (args.stages.page ?? 0),
					read:
						run.read +
						(args.outcome === "read" || args.outcome === "no_key" ? 1 : 0),
					updatedAt: Date.now(),
				});
			}
		}
		return traceId;
	},
	returns: v.union(v.id("pipelineTraces"), v.null()),
});

/**
 * The lot at `index` is done: move to the next, spaced like the sweep, or
 * mark the run done and cancel its watchdog. A stopped run stays stopped.
 */
export const advance = internalMutation({
	args: { index: v.number(), runId: v.id("pipelineRuns") },
	handler: async (ctx, args) => {
		const run = await ctx.db.get("pipelineRuns", args.runId);
		if (!activeAt(run, args.index)) {
			return null;
		}
		const next = args.index + 1;
		const now = Date.now();
		if (next >= run.total) {
			await ctx.db.patch("pipelineRuns", args.runId, {
				currentProductId: undefined,
				currentStage: undefined,
				index: next,
				message: undefined,
				stageStartedAt: undefined,
				status: "done",
				updatedAt: now,
			});
			await cancelWatchdog(ctx, run);
			return null;
		}
		await ctx.db.patch("pipelineRuns", args.runId, {
			currentStage: undefined,
			index: next,
			message: undefined,
			updatedAt: now,
		});
		await ctx.scheduler.runAfter(
			PAGE_SWEEP_SPACING_MS,
			internal.nerdStuff.runLot,
			{ index: next, runId: args.runId }
		);
		return null;
	},
	returns: v.null(),
});

/** The feed pass replayed on the stored product, for the trace's FEED cell. */
export const feedTrace = (
	product: Pick<Doc<"products">, "name"> & LotCopy
): Infer<typeof traceFeedValidator> => {
	const tags = product.tags ?? [];
	const verdict = classifyLot({
		productType: product.productType,
		tags,
		title: product.name,
	});
	const attributes = parseLotAttributes({
		blockText: product.description,
		tags,
		title: product.name,
	});
	for (const field of [
		"elevation",
		"origin",
		"process",
		"producer",
		"region",
		"roastLevel",
		"variety",
	] as const) {
		if (product[field] !== undefined) {
			attributes[field] = product[field];
		}
	}
	const notes =
		joinNotes(product.roasterNotes) ??
		extractRoasterNotes(product.description ?? "", tags);
	return {
		attributes: Object.entries(attributes)
			.filter((entry): entry is [string, string] => entry[1] !== undefined)
			.map(([field, value]) => ({ field, value })),
		isLot: verdict.isLot,
		...(notes === null ? {} : { notes }),
		rule: verdict.rule,
	};
};

/** The gate's recorded answer, when the lot has a shadow row. */
const gateTrace = (
	shadow: Doc<"lotClassifierShadow"> | null
): Infer<typeof traceGateValidator> | undefined =>
	shadow === null
		? undefined
		: {
				agreed: shadow.agreed,
				coffeeProbability: shadow.coffeeProbability,
				jevChoice: shadow.jevChoice,
			};

/**
 * Read one lot of the run: replay the feed pass, look up the gate's
 * answer, read the page through the budget, store its facts, record the
 * trace, advance. A deferred read runs again at the budget's word with the
 * same index, up to MAX_READ_DEFERRALS; a stopped run exits here.
 */
export const runLot = internalAction({
	args: {
		deferrals: v.optional(v.number()),
		index: v.number(),
		reserved: v.optional(v.boolean()),
		runId: v.id("pipelineRuns"),
	},
	handler: async (ctx, args) => {
		const context = await ctx.runQuery(internal.nerdStuff.lotContext, {
			index: args.index,
			runId: args.runId,
		});
		if (context === null) {
			return null;
		}
		const { product, roaster, run, shadow } = context;
		const url =
			product === null || roaster === null
				? null
				: lotShopUrl(roaster, product);
		const startedAt = Date.now();
		const deferrals = args.deferrals ?? 0;
		const base = {
			...(deferrals === 0 ? {} : { deferrals }),
			name: product?.name ?? "",
			roasterId: run.roasterId,
			runId: run._id,
			startedAt,
			url: url ?? "",
		};
		const stage = async (s: RunStage, message?: string): Promise<void> => {
			await ctx.runMutation(internal.nerdStuff.setStage, {
				index: args.index,
				message,
				runId: args.runId,
				stage: s,
			});
		};
		if (product === null || url === null) {
			await ctx.runMutation(internal.nerdStuff.recordTrace, {
				...emptyTraceDraft(),
				...base,
				error: product === null ? "lot gone" : "no shop page",
				finishedAt: Date.now(),
				outcome: "failed",
				productId: product?._id ?? run.productIds[args.index],
			});
			await ctx.runMutation(internal.nerdStuff.advance, {
				index: args.index,
				runId: args.runId,
			});
			return null;
		}
		const withProduct = {
			...base,
			feed: feedTrace(product),
			gate: gateTrace(shadow),
			productId: product._id,
		};
		await stage("feed");
		await stage("gate");
		await stage("page");
		const mayDefer = deferrals < MAX_READ_DEFERRALS;
		try {
			const read = await readPageFacts(
				ctx,
				url,
				"",
				product.name,
				{ reserve: mayDefer, reserved: args.reserved },
				stage
			);
			await stage("store");
			await ctx.runMutation(internal.pageFacts.store, {
				...storeArgs(read),
				productId: product._id,
			});
			await ctx.runMutation(internal.nerdStuff.recordTrace, {
				...read.trace,
				...withProduct,
				...(read.jev === "unreachable" ? { error: "Jev did not answer" } : {}),
				finishedAt: Date.now(),
				outcome: readOutcome(read),
			});
		} catch (error) {
			if (error instanceof ReadDeferredError && mayDefer) {
				await ctx.runMutation(internal.nerdStuff.noteDeferral, {
					index: args.index,
					runId: args.runId,
				});
				await ctx.scheduler.runAfter(
					error.retryAfter,
					internal.nerdStuff.runLot,
					{
						deferrals: deferrals + 1,
						index: args.index,
						reserved: error.reserved,
						runId: args.runId,
					}
				);
				return null;
			}
			await ctx.runMutation(internal.nerdStuff.recordTrace, {
				...emptyTraceDraft(),
				...withProduct,
				...(error instanceof ReadDeferredError
					? { outcome: "deferred" as const }
					: { error: errorText(error), outcome: "failed" as const }),
				finishedAt: Date.now(),
			});
		}
		await ctx.runMutation(internal.nerdStuff.advance, {
			index: args.index,
			runId: args.runId,
		});
		return null;
	},
	returns: v.null(),
});

/** One run. Anyone may read. */
export const run = query({
	args: { runId: v.id("pipelineRuns") },
	handler: async (ctx, args) => await ctx.db.get("pipelineRuns", args.runId),
	returns: nullableRun,
});

/** The newest run, so the page opens on whatever ran last. */
export const latestRun = query({
	args: {},
	handler: async (ctx) =>
		await ctx.db
			.query("pipelineRuns")
			.withIndex("by_created_at")
			.order("desc")
			.first(),
	returns: nullableRun,
});

/** A trace joined with the lot's address, so the row can link its page. Either half may be gone. */
const addressedTrace = traceDoc.extend({
	handle: v.union(v.string(), v.null()),
	roasterSlug: v.union(v.string(), v.null()),
});

const withAddress = async (
	ctx: QueryCtx,
	rows: Doc<"pipelineTraces">[]
): Promise<Infer<typeof addressedTrace>[]> =>
	await Promise.all(
		rows.map(async (row) => {
			const [product, roaster] = await Promise.all([
				ctx.db.get("products", row.productId),
				ctx.db.get("roasters", row.roasterId),
			]);
			return {
				...row,
				handle: product?.handle ?? null,
				roasterSlug: roaster?.slug ?? null,
			};
		})
	);

/** One run's traces, oldest first, with the lot's address. Bounded by the run's lot count. */
export const traces = query({
	args: { runId: v.id("pipelineRuns") },
	handler: async (ctx, args) =>
		await withAddress(
			ctx,
			await ctx.db
				.query("pipelineTraces")
				.withIndex("by_run_id_and_started_at", (q) => q.eq("runId", args.runId))
				.take(MAX_RUN_LOTS)
		),
	returns: v.array(addressedTrace),
});

/** One lot's evidence remains reachable after it leaves the recent list. */
export const lotTrace = query({
	args: { roaster: v.string(), lot: v.string() },
	handler: async (ctx, args) => {
		const roaster = await ctx.db
			.query("roasters")
			.withIndex("by_slug", (q) => q.eq("slug", args.roaster))
			.unique();
		if (!roaster || roaster.status !== "active") {
			return null;
		}
		const product = await ctx.db
			.query("products")
			.withIndex("by_roaster_and_handle", (q) =>
				q.eq("roasterId", roaster._id).eq("handle", args.lot)
			)
			.unique();
		if (!product) {
			return null;
		}
		const trace = await ctx.db
			.query("pipelineTraces")
			.withIndex("by_product_id_and_started_at", (q) =>
				q.eq("productId", product._id)
			)
			.order("desc")
			.first();
		return (
			trace && { ...trace, handle: product.handle, roasterSlug: roaster.slug }
		);
	},
	returns: v.union(addressedTrace, v.null()),
});

/** The live tail: the newest traces across every read, with the lot's address. */
export const recentTraces = query({
	args: { limit: v.optional(v.number()) },
	handler: async (ctx, args) =>
		await withAddress(
			ctx,
			await ctx.db
				.query("pipelineTraces")
				.withIndex("by_started_at")
				.order("desc")
				.take(
					Math.min(Math.max(1, Math.floor(args.limit ?? 20)), RECENT_TRACES_CAP)
				)
		),
	returns: v.array(addressedTrace),
});

/**
 * Daily: traces older than TRACE_RETENTION_MS and runs older than
 * RUN_RETENTION_MS go, PRUNE_BATCH at a time; a full batch schedules the
 * next pass.
 */
export const prune = internalMutation({
	args: {},
	handler: async (ctx) => {
		const now = Date.now();
		const oldTraces = await ctx.db
			.query("pipelineTraces")
			.withIndex("by_started_at", (q) =>
				q.lt("startedAt", now - TRACE_RETENTION_MS)
			)
			.take(PRUNE_BATCH);
		await Promise.all(oldTraces.map((row) => ctx.db.delete(row._id)));
		const oldRuns = await ctx.db
			.query("pipelineRuns")
			.withIndex("by_created_at", (q) =>
				q.lt("createdAt", now - RUN_RETENTION_MS)
			)
			.take(PRUNE_BATCH);
		await Promise.all(oldRuns.map((row) => ctx.db.delete(row._id)));
		if (oldTraces.length === PRUNE_BATCH || oldRuns.length === PRUNE_BATCH) {
			await ctx.scheduler.runAfter(0, internal.nerdStuff.prune, {});
		}
		return oldTraces.length + oldRuns.length;
	},
	returns: v.number(),
});
