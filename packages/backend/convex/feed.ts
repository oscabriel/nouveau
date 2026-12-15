import { AgentMail } from "@agentmail/convex";
import type { OutboundId, OutboundStatus } from "@agentmail/convex";
import { v } from "convex/values";

import { components } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { query } from "./_generated/server";
import {
	ALERT_WORTHY_TYPES,
	DEMO_SHOP_LIMIT,
	MAX_WATCHES_PER_USER,
} from "./constants";
import { crawlStatusValidator, getCrawlStatus } from "./health";
import type { CrawlStatus } from "./health";
import { optionalUserId } from "./identity";
import { mergedFacts } from "./lotFacts";
import { lotAvailability } from "./lotStock";
import { isDemo } from "./readOnly";
import { familiesOf, tastingFamilyValidator } from "./tasting";
import type { TastingFamily } from "./tasting";

/** How many events a single feed query returns, before the client loads more. */
export const FEED_LIMIT = 30;

/** Per-roaster slice of the personalized feed merge. */
const PER_ROASTER_LIMIT = 10;

/**
 * Card shape for feed rendering; the lot links to the roaster's own shop.
 * Carries the lot image and the roaster's city so the landing can render
 * the image row and the table (lot, roaster, city, origin, process, price).
 * Exported because the landing tiles' drop padding hydrates the same rows.
 */
export const feedCardValidator = v.object({
	detectedAt: v.number(),
	eventId: v.id("dropEvents"),
	// The wheel families the lot's roaster notes resolve to (tasting.ts),
	// for the /drops family filter and the pill links. Empty when the lot
	// has no notes the wheel knows.
	families: v.array(tastingFamilyValidator),
	imageUrl: v.union(v.string(), v.null()),
	// The lot's address pair (ADR-0011): links go /roaster/$roasterSlug/$lotHandle.
	lotHandle: v.string(),
	lotUrl: v.string(),
	// The lot's lowest available price (the rollup's price half); the drops
	// page's non-price-drop rows show it prefixed "from" (ADR-0015).
	minPriceCents: v.union(v.number(), v.null()),
	newPriceCents: v.union(v.number(), v.null()),
	oldPriceCents: v.union(v.number(), v.null()),
	origin: v.union(v.string(), v.null()),
	process: v.union(v.string(), v.null()),
	productId: v.id("products"),
	productName: v.string(),
	roasterCity: v.string(),
	roasterName: v.string(),
	roasterSlug: v.string(),
	roasterState: v.string(),
	type: v.union(
		v.literal("new"),
		v.literal("back_in_stock"),
		v.literal("price_drop")
	),
	// The headline size the card names, then every moved size a collapsed
	// burst cited (the pre-collapse events carry only the headline).
	variantName: v.union(v.string(), v.null()),
	variantNames: v.array(v.string()),
});

type AlertType = (typeof ALERT_WORTHY_TYPES)[number];

export interface FeedCard {
	detectedAt: number;
	eventId: Id<"dropEvents">;
	families: TastingFamily[];
	imageUrl: string | null;
	lotHandle: string;
	lotUrl: string;
	minPriceCents: number | null;
	newPriceCents: number | null;
	oldPriceCents: number | null;
	origin: string | null;
	process: string | null;
	productName: string;
	productId: Id<"products">;
	roasterCity: string;
	roasterName: string;
	roasterSlug: string;
	roasterState: string;
	type: AlertType;
	variantName: string | null;
	variantNames: string[];
}

const isAlertWorthy = (
	event: Doc<"dropEvents">
): event is Doc<"dropEvents"> & { type: AlertType } =>
	(ALERT_WORTHY_TYPES as readonly string[]).includes(event.type);

/** Hydrate a drop event into a card; null when its product/roaster vanished. */
const toCard = async (
	ctx: QueryCtx,
	event: Doc<"dropEvents"> & { type: AlertType }
): Promise<FeedCard | null> => {
	const product = await ctx.db.get(event.productId);
	const roaster = await ctx.db.get(event.roasterId);
	if (product === null || roaster === null) {
		return null;
	}
	const variant = event.variantId ? await ctx.db.get(event.variantId) : null;
	// Headline first, then the rest of the burst. A collapsed event's
	// variantIds already includes the headline, so it is filtered out of the
	// tail rather than cited twice.
	const cited = [
		...(event.variantId === undefined ? [] : [event.variantId]),
		...(event.variantIds ?? []).filter((id) => id !== event.variantId),
	];
	const moved = await Promise.all(
		cited.map(async (id) => await ctx.db.get(id))
	);
	const variantNames = moved
		.map((doc) => doc?.name)
		.filter((name): name is string => name !== undefined);
	const facts = mergedFacts(product);
	return {
		detectedAt: event.detectedAt,
		eventId: event._id,
		families: familiesOf(facts.notes),
		imageUrl: product.imageUrl ?? null,
		// The lot's address pair (ADR-0011): the drop table links
		// /roaster/$roasterSlug/$lotHandle instead of the shop URL.
		lotHandle: product.handle,
		lotUrl: `${roaster.websiteUrl}/products/${product.handle}`,
		minPriceCents: product.minPriceCents ?? null,
		newPriceCents: event.newPriceCents ?? null,
		oldPriceCents: event.oldPriceCents ?? null,
		origin: facts.origin,
		process: facts.process,
		productId: product._id,
		productName: product.name,
		roasterCity: roaster.city,
		roasterName: roaster.name,
		roasterSlug: roaster.slug,
		roasterState: roaster.state,
		type: event.type,
		variantName: variant?.name ?? null,
		variantNames,
	};
};

const nonNull = <T>(value: T | null): value is T => value !== null;

const agentmail = new AgentMail(components.agentmail);

/**
 * Map the AgentMail lifecycle onto the ledger's vocabulary; bounced,
 * complained and rejected all mean the alert did not land.
 */
const deliveryFromComponent = (
	status: OutboundStatus
): "pending" | "sent" | "delivered" | "failed" => {
	if (status === "delivered") {
		return "delivered";
	}
	if (status === "sent") {
		return "sent";
	}
	return status === "pending" ? "pending" : "failed";
};

/** Merge already-descending-sorted lists into one descending list. */
const mergeDesc = <T>(lists: T[][], by: (item: T) => number): T[] => {
	const streams = lists.map((list) => ({ cursor: 0, list }));
	const total = lists.reduce((sum, list) => sum + list.length, 0);
	const merged: T[] = [];
	for (let pushed = 0; pushed < total; pushed += 1) {
		let best: T | undefined;
		let bestStream: { cursor: number; list: T[] } | null = null;
		for (const stream of streams) {
			const item = stream.list[stream.cursor];
			if (item === undefined) {
				continue;
			}
			if (best === undefined || by(item) > by(best)) {
				best = item;
				bestStream = stream;
			}
		}
		if (best === undefined || bestStream === null) {
			return merged;
		}
		merged.push(best);
		bestStream.cursor += 1;
	}
	return merged;
};

/**
 * Global live feed (build spec §8.1): recent alert-worthy drops across all
 * roasters, newest first. One desc scan per alert-worthy type, merged.
 */
export const dropCards = async (
	ctx: QueryCtx,
	limit: number
): Promise<FeedCard[]> => {
	const perType = await Promise.all(
		ALERT_WORTHY_TYPES.map((type) =>
			ctx.db
				.query("dropEvents")
				.withIndex("by_type_and_detected_at", (q) => q.eq("type", type))
				.order("desc")
				.take(limit)
		)
	);
	const merged = mergeDesc(perType, (event) => event.detectedAt);
	const cards = await Promise.all(
		merged.filter(isAlertWorthy).map((e) => toCard(ctx, e))
	);
	return cards.filter(nonNull).slice(0, limit);
};

// Prefer lots that show a bag size and an origin in the demo. Use a stable
// sample across refreshes, even when all lots have the same lastSeenAt.
const catalogScore = (lot: Doc<"products">) =>
	Number(!!lot.weightOptions?.length) + Number(!!lot.origin);

export const sampleAvailableLots = async (
	ctx: QueryCtx,
	roasterId: Id<"roasters">
) => {
	const lots = await ctx.db
		.query("products")
		.withIndex("by_roaster_and_external_id", (q) =>
			q.eq("roasterId", roasterId)
		)
		.order("desc")
		.take(6);
	return (
		lots
			.filter((lot) => lotAvailability(lot) && !lot.missedCrawls)
			// oxlint-disable-next-line unicorn/no-array-sort -- ES2021 backend; filter created a new array
			.sort((a, b) => catalogScore(b) - catalogScore(a))
	);
};

const LOTS_PER_SHOP = 3;
export const demoCatalog = query({
	args: {},
	handler: async (ctx) => {
		if (!isDemo()) {
			return [];
		}
		const roasters = await ctx.db
			.query("roasters")
			.withIndex("by_status_and_state", (q) => q.eq("status", "active"))
			.take(DEMO_SHOP_LIMIT);
		const shops = await Promise.all(
			roasters.map(async (roaster) => {
				const lots = await sampleAvailableLots(ctx, roaster._id);
				return lots.slice(0, LOTS_PER_SHOP).map((lot) => ({
					checkedAt: lot.lastSeenAt,
					imageUrl: lot.imageUrl ?? null,
					lotHandle: lot.handle,
					minPriceCents: lot.minPriceCents ?? null,
					origin: mergedFacts(lot).origin,
					productId: lot._id,
					productName: lot.name,
					roasterCity: roaster.city,
					roasterName: roaster.name,
					roasterSlug: roaster.slug,
					roasterState: roaster.state,
					type: "catalog" as const,
				}));
			})
		);
		// Show one lot from each shop before showing a second.
		return Array.from({ length: LOTS_PER_SHOP }, (_, index) =>
			shops.map((lots) => lots[index]).filter((lot) => lot !== undefined)
		).flat();
	},
	returns: v.array(
		v.object({
			checkedAt: v.number(),
			imageUrl: v.union(v.string(), v.null()),
			lotHandle: v.string(),
			minPriceCents: v.union(v.number(), v.null()),
			origin: v.union(v.string(), v.null()),
			productId: v.id("products"),
			productName: v.string(),
			roasterCity: v.string(),
			roasterName: v.string(),
			roasterSlug: v.string(),
			roasterState: v.string(),
			type: v.literal("catalog"),
		})
	),
});

export const globalFeed = query({
	args: { limit: v.optional(v.number()) },
	handler: (ctx, args) =>
		dropCards(ctx, Math.min(args.limit ?? FEED_LIMIT, 100)),
	returns: v.array(feedCardValidator),
});

/** Drop history for one roaster page: alert-worthy events, newest first. */
export const roasterFeed = query({
	args: { limit: v.optional(v.number()), roasterId: v.id("roasters") },
	handler: async (ctx, args) => {
		const limit = Math.min(args.limit ?? FEED_LIMIT, 100);
		const events = await ctx.db
			.query("dropEvents")
			.withIndex("by_roaster_and_detected_at", (q) =>
				q.eq("roasterId", args.roasterId)
			)
			.order("desc")
			.take(limit * 2);
		const cards = await Promise.all(
			events.filter(isAlertWorthy).map((e) => toCard(ctx, e))
		);
		return cards.filter(nonNull).slice(0, limit);
	},
	returns: v.array(feedCardValidator),
});

/**
 * Personalized feed (build spec §8.1): alert-worthy events from watched
 * roasters only, with the delivery footer status from the notifications
 * ledger. Signed-out callers get an empty feed.
 */
export const personalizedFeed = query({
	args: { limit: v.optional(v.number()) },
	handler: async (ctx, args) => {
		const limit = Math.min(args.limit ?? FEED_LIMIT, 100);
		const userId = await optionalUserId(ctx);
		if (userId === null) {
			return [];
		}
		const watches = await ctx.db
			.query("watches")
			.withIndex("by_user_id", (q) => q.eq("userId", userId))
			.take(MAX_WATCHES_PER_USER);
		const perRoaster = await Promise.all(
			watches.map((watch) =>
				ctx.db
					.query("dropEvents")
					.withIndex("by_roaster_and_detected_at", (q) =>
						q.eq("roasterId", watch.roasterId)
					)
					.order("desc")
					.take(PER_ROASTER_LIMIT)
			)
		);
		const events = mergeDesc(perRoaster, (event) => event.detectedAt)
			.filter(isAlertWorthy)
			.slice(0, limit);
		const cards = await Promise.all(
			events.map(async (event) => {
				const card = await toCard(ctx, event);
				if (card === null) {
					return null;
				}
				const notification = await ctx.db
					.query("notifications")
					.withIndex("by_user_and_drop_event", (q) =>
						q.eq("userId", userId).eq("dropEventId", event._id)
					)
					.first();
				let deliveryStatus: "pending" | "sent" | "delivered" | "failed" | null =
					notification?.deliveryStatus ?? null;
				// With an outboundId, the component's reactive lifecycle is the
				// truth; the ledger row only carries the pre-send state.
				if (notification?.outboundId !== undefined) {
					const status = await agentmail.status(
						ctx,
						notification.outboundId as OutboundId
					);
					if (status !== null) {
						deliveryStatus = deliveryFromComponent(status.status);
					}
				}
				return {
					...card,
					deliveryStatus,
				};
			})
		);
		return cards.filter(nonNull);
	},
	returns: v.array(
		v.object({
			...feedCardValidator.fields,
			deliveryStatus: v.union(
				v.literal("pending"),
				v.literal("sent"),
				v.literal("delivered"),
				v.literal("failed"),
				v.null()
			),
		})
	),
});

/**
 * Unhealthy-banner input (build spec §8.1): watched roasters whose crawl
 * source is not healthy. One quiet line above the personalized feed.
 */
export const unhealthyWatches = query({
	args: {},
	handler: async (ctx) => {
		const userId = await optionalUserId(ctx);
		if (userId === null) {
			return [];
		}
		const watches = await ctx.db
			.query("watches")
			.withIndex("by_user_id", (q) => q.eq("userId", userId))
			.take(MAX_WATCHES_PER_USER);
		const rows = await Promise.all(
			watches.map(async (watch) => {
				const roaster = await ctx.db.get(watch.roasterId);
				if (roaster === null) {
					return null;
				}
				return {
					name: roaster.name,
					status: await getCrawlStatus(ctx, watch.roasterId),
				};
			})
		);
		return rows.filter(
			(row): row is { name: string; status: CrawlStatus } =>
				row !== null && row.status.health !== "watching"
		);
	},
	returns: v.array(
		v.object({
			name: v.string(),
			status: crawlStatusValidator,
		})
	),
});
