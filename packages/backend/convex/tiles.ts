// The landing's tiles (ADR-0014): the three most recent rated logs whose lot
// has a photo, ordered by log time, with the rating the tile renders as
// stars. Until three such logs exist, recent drops with photos pad the
// slots, so the first rating appears the moment it lands. Shuffle draws
// three from the most recent fifty rated logs with photos, deduped by
// taster, keeping the query bounded.

import type { Infer } from "convex/values";
import { v } from "convex/values";

import type { Doc, Id } from "./_generated/dataModel";
import type { QueryCtx } from "./_generated/server";
import { query } from "./_generated/server";
import { MAX_TILE_POOL, TILE_COUNT, TILE_SCAN_LIMIT } from "./constants";
import { dropCards, FEED_LIMIT, sampleAvailableLots } from "./feed";
import type { FeedCard } from "./feed";
import { isDemo } from "./readOnly";

/** One tile: a rated log or, when padding, a recent drop. */
export const tileValidator = v.object({
	// The lot's address pair (ADR-0011): tiles link /roaster/$slug/$handle.
	handle: v.string(),
	id: v.id("products"),
	imageUrl: v.string(),
	kind: v.union(v.literal("log"), v.literal("drop"), v.literal("catalog")),
	name: v.string(),
	// Null on a drop tile: only rated-log tiles carry stars.
	rating: v.union(v.number(), v.null()),
	roaster: v.object({ name: v.string(), slug: v.string() }),
	// The rater, on log tiles: the display name and the /$user address
	// (handle, or the id for rows predating handles, ADR-0011). Null on a
	// drop tile.
	taster: v.union(
		v.object({ address: v.string(), name: v.union(v.string(), v.null()) }),
		v.null()
	),
});

type Tile = Infer<typeof tileValidator>;

const logTile = (
	log: Doc<"logs">,
	product: Doc<"products">,
	roaster: { name: string; slug: string },
	user: Doc<"users">
): Tile => ({
	handle: product.handle,
	id: product._id,
	imageUrl: product.imageUrl ?? "",
	kind: "log",
	name: product.name,
	rating: log.rating ?? null,
	roaster,
	taster: { address: user.handle ?? user._id, name: user.name ?? null },
});

const dropTile = (card: FeedCard): Tile => ({
	handle: card.lotHandle,
	id: card.productId,
	imageUrl: card.imageUrl ?? "",
	kind: "drop",
	name: card.productName,
	rating: null,
	roaster: { name: card.roasterName, slug: card.roasterSlug },
	taster: null,
});

/**
 * The most recent rated logs whose lot has a photo, oldest dropped first,
 * capped at MAX_TILE_POOL. The scan stops after TILE_SCAN_LIMIT logs so a
 * young app (mostly unrated, photoless logs) cannot read the whole table.
 */
interface RatedLog {
	log: Doc<"logs">;
	/** The lot, read once for the photo check and reused to hydrate. */
	product: Doc<"products">;
}

const ratedPool = async (ctx: QueryCtx): Promise<RatedLog[]> => {
	const pool: RatedLog[] = [];
	const photoless = new Set<Id<"products">>();
	const logs = await ctx.db
		.query("logs")
		.withIndex("by_logged_at")
		.order("desc")
		.take(TILE_SCAN_LIMIT);
	for (const log of logs) {
		if (pool.length >= MAX_TILE_POOL) {
			break;
		}
		if (log.rating === undefined) {
			continue;
		}
		// A lot read once per query; most logs cite the same few lots.
		if (photoless.has(log.productId)) {
			continue;
		}
		// oxlint-disable-next-line no-await-in-loop -- bounded by TILE_SCAN_LIMIT; stops as soon as the pool is full
		const product = await ctx.db.get(log.productId);
		if (product === null || product.imageUrl === undefined) {
			photoless.add(log.productId);
			continue;
		}
		pool.push({ log, product });
	}
	return pool;
};

/** Park–Miller LCG: a seeded PRNG, so a shuffled draw stays stable per seed. */
const seededRandom = (seed: number): (() => number) => {
	let state = Math.abs(Math.trunc(seed)) % 2_147_483_647;
	if (state === 0) {
		state = 1;
	}
	return () => {
		state = (state * 16_807) % 2_147_483_647;
		return (state - 1) / 2_147_483_646;
	};
};

/** `count` distinct items drawn with the seed, deterministic per seed. */
const draw = <T>(items: T[], count: number, seed: number): T[] => {
	if (items.length <= count) {
		return [...items];
	}
	const random = seededRandom(seed);
	const remaining = [...items];
	const picked: T[] = [];
	for (let i = 0; i < count; i += 1) {
		const index = Math.floor(random() * remaining.length);
		const item = remaining[index];
		if (item === undefined) {
			break;
		}
		picked.push(item);
		remaining.splice(index, 1);
	}
	return picked;
};

// Baseline crawls produce no drops. Show real catalog photos without inventing events.
const demoTiles = async (ctx: QueryCtx, seed?: number): Promise<Tile[]> => {
	const roasters = await ctx.db
		.query("roasters")
		.withIndex("by_status_and_state", (q) => q.eq("status", "active"))
		.take(TILE_COUNT);
	const tiles = await Promise.all(
		roasters.map(async (roaster) => {
			const lots = await sampleAvailableLots(ctx, roaster._id);
			const options = lots.filter((lot) => lot.imageUrl);
			const [lot] = seed === undefined ? options : draw(options, 1, seed);
			if (!lot?.imageUrl) {
				return null;
			}
			return {
				handle: lot.handle,
				id: lot._id,
				imageUrl: lot.imageUrl,
				kind: "catalog" as const,
				name: lot.name,
				rating: null,
				roaster: { name: roaster.name, slug: roaster.slug },
				taster: null,
			};
		})
	);
	return tiles.filter((tile) => tile !== null);
};

/**
 * The landing's tiles, public. Without a seed: the newest ratings, one per
 * taster, padded with recent drops. With a seed (the client's Date.now()
 * on the Shuffle click): a seeded draw from the deduped pool. Log tiles
 * name their taster (batch 8, 2026-09-21), so each picked log reads its
 * user.
 */
export const ratedTiles = query({
	args: { shuffleSeed: v.optional(v.number()) },
	handler: async (ctx, args) => {
		const pool = await ratedPool(ctx);
		// Newest log per taster once more than three rated logs exist
		// (ADR-0014): one taster cannot fill all three tiles, but the first
		// few ratings all show whoever made them.
		const seenUsers = new Set<Id<"users">>();
		const deduped =
			pool.length > TILE_COUNT
				? pool.filter(({ log }) => {
						if (seenUsers.has(log.userId)) {
							return false;
						}
						seenUsers.add(log.userId);
						return true;
					})
				: pool;
		const picked =
			args.shuffleSeed === undefined
				? deduped.slice(0, TILE_COUNT)
				: draw(deduped, TILE_COUNT, args.shuffleSeed);
		const hydrated = await Promise.all(
			picked.map(async ({ log, product }) => {
				const [roaster, user] = await Promise.all([
					ctx.db.get(product.roasterId),
					ctx.db.get(log.userId),
				]);
				if (roaster === null || user === null) {
					return null;
				}
				return logTile(
					log,
					product,
					{ name: roaster.name, slug: roaster.slug },
					user
				);
			})
		);
		const tiles = hydrated.filter(
			(tile): tile is Exclude<typeof tile, null> => tile !== null
		);
		if (tiles.length < TILE_COUNT) {
			const drops = await dropCards(ctx, FEED_LIMIT);
			const shownLots = new Set(tiles.map((tile) => tile.id));
			for (const card of drops) {
				if (tiles.length >= TILE_COUNT) {
					break;
				}
				if (card.imageUrl === null || shownLots.has(card.productId)) {
					continue;
				}
				shownLots.add(card.productId);
				tiles.push(dropTile(card));
			}
		}
		if (isDemo() && tiles.length < TILE_COUNT) {
			const catalog = await demoTiles(ctx, args.shuffleSeed);
			const shown = new Set(tiles.map((tile) => tile.id));
			return [...tiles, ...catalog.filter((tile) => !shown.has(tile.id))].slice(
				0,
				TILE_COUNT
			);
		}
		return tiles;
	},
	returns: v.array(tileValidator),
});
