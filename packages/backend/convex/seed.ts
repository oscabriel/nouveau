import { v } from "convex/values";

import { internalMutation, mutation } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import { requireDemoChecks } from "./checkNow";
import {
	DEFAULT_CADENCE_MINUTES,
	DEMO_DOMAINS,
	DEMO_SHOP_LIMIT,
} from "./constants";
import { startCrawl } from "./crawlSources";
import { isCrawlRunning } from "./health";
import { requireUserId } from "./identity";
import { assertWritable, isDemo } from "./readOnly";
import { slugifyDomain } from "./slugs";

// The 20 verified US roasters from issue #3 (all Shopify, /products.json
// confirmed live 2026-08-30). Product page for Coava lives on a subdomain; its
// dedup domain is still the registrable domain.
//
// `cadenceMinutes` (#33): two weeks of dev dropEvents showed the drop
// roasters release inside one-hour windows on a fixed weekday (Proud Mary
// Wed 11-15, Verve Fri 07, Onyx Thu 11, Ruby Wed 07, Sey Wed 16-19); a
// 60-minute cadence lands anywhere in that hour, 15 lands within it. 30 for
// roasters with a few detections a week; the rest take the 60 default.
const SEED_ROASTERS = [
	{
		cadenceMinutes: 15,
		city: "Rogers",
		domain: "onyxcoffeelab.com",
		name: "Onyx Coffee Lab",
		productPath: "/collections/coffee",
		state: "AR",
	},
	{
		cadenceMinutes: 15,
		city: "Brooklyn",
		domain: "seycoffee.com",
		name: "Sey Coffee",
		productPath: "/collections/all",
		state: "NY",
	},
	{
		cadenceMinutes: 30,
		city: "Brooklyn",
		domain: "regaliacoffee.com",
		name: "Regalia",
		productPath: "/collections/all",
		state: "NY",
	},
	{
		cadenceMinutes: 30,
		city: "San Francisco",
		domain: "blossomcoffeeroasters.com",
		name: "Blossom Coffee Roasters",
		productPath: "/collections/all",
		state: "CA",
	},
	{
		cadenceMinutes: 15,
		city: "Portland",
		domain: "proudmarycoffee.com",
		name: "Proud Mary Coffee",
		productPath: "/collections/all/coffee",
		state: "OR",
	},
	{
		cadenceMinutes: 15,
		city: "Lancaster",
		domain: "drinkpassenger.com",
		name: "Passenger Coffee",
		productPath: "/collections/coffee",
		state: "PA",
		// The apex is a headless front with no products.json; the Shopify shop
		// (and its feed) live on www.
		website: "https://www.drinkpassenger.com",
	},
	{
		cadenceMinutes: 15,
		city: "Santa Cruz",
		domain: "vervecoffee.com",
		name: "Verve Coffee Roasters",
		productPath: "/collections/coffee",
		state: "CA",
	},
	{
		city: "San Francisco",
		domain: "sightglasscoffee.com",
		name: "Sightglass Coffee",
		productPath: "/collections/coffee",
		state: "CA",
	},
	{
		city: "Portland",
		domain: "heartroasters.com",
		name: "Heart Coffee Roasters",
		productPath: "/collections/beans",
		state: "OR",
	},
	{
		city: "Portland",
		domain: "coavacoffee.com",
		name: "Coava Coffee Roasters",
		productPath: "/collections/all",
		state: "OR",
		website: "https://shop.coavacoffee.com",
	},
	{
		city: "Portland",
		domain: "stumptowncoffee.com",
		name: "Stumptown Coffee Roasters",
		productPath: "/collections/all",
		state: "OR",
	},
	{
		cadenceMinutes: 30,
		city: "Chicago",
		domain: "intelligentsia.com",
		name: "Intelligentsia Coffee",
		productPath: "/collections/coffee",
		state: "IL",
	},
	{
		cadenceMinutes: 30,
		city: "Grand Rapids",
		domain: "madcapcoffee.com",
		name: "Madcap Coffee Company",
		productPath: "/collections/coffee",
		state: "MI",
	},
	{
		cadenceMinutes: 15,
		city: "Wisconsin Rapids",
		domain: "rubycoffeeroasters.com",
		name: "Ruby Coffee Roasters",
		productPath: "/collections/coffee",
		state: "WI",
	},
	{
		cadenceMinutes: 15,
		city: "Topeka",
		domain: "ptscoffee.com",
		name: "PT's Coffee Roasting Co.",
		productPath: "/collections/coffee",
		state: "KS",
	},
	{
		city: "Lakewood",
		domain: "sweetbloomcoffee.com",
		name: "Sweet Bloom Coffee",
		productPath: "/collections/coffee",
		state: "CO",
	},
	{
		cadenceMinutes: 30,
		city: "Durham",
		domain: "counterculturecoffee.com",
		name: "Counter Culture Coffee",
		productPath: "/shop",
		state: "NC",
	},
	{
		city: "Philadelphia",
		domain: "lacolombe.com",
		name: "La Colombe Coffee Roasters",
		productPath: "/collections/coffee",
		state: "PA",
	},
	{
		cadenceMinutes: 30,
		city: "San Antonio",
		domain: "meritcoffee.com",
		name: "Merit Coffee Co.",
		productPath: "/collections/coffee",
		state: "TX",
	},
	{
		city: "Atlanta",
		domain: "eastpole.coffee",
		name: "East Pole Coffee Co.",
		productPath: "/collections/coffee",
		state: "GA",
	},
] as const;

type SeedRoaster = (typeof SEED_ROASTERS)[number];

const cadenceOf = (roaster: SeedRoaster): number =>
	"cadenceMinutes" in roaster
		? roaster.cadenceMinutes
		: DEFAULT_CADENCE_MINUTES;

const urlsOf = (
	roaster: SeedRoaster
): { productPageUrl: string; websiteUrl: string } => {
	const websiteUrl =
		"website" in roaster ? roaster.website : `https://${roaster.domain}`;
	return { productPageUrl: `${websiteUrl}${roaster.productPath}`, websiteUrl };
};

const demoRoasters = SEED_ROASTERS.filter((r) => DEMO_DOMAINS.has(r.domain));

// Idempotent: re-running skips roasters whose slug already exists.
// Roasters enter as `pending` and flip to `active` when their baseline crawl
// lands (data-driven, per the locked behavioral rules).
const seedRoasters = async (
	ctx: MutationCtx,
	seeds: readonly SeedRoaster[]
) => {
	const now = Date.now();
	const existing = await ctx.db.query("roasters").take(1000);
	const seenSlugs = new Set(existing.map((roaster) => roaster.slug));
	const fresh = seeds.filter(
		(roaster) => !seenSlugs.has(slugifyDomain(roaster.domain))
	);

	const roasterIds = await Promise.all(
		fresh.map((roaster) => {
			const { productPageUrl, websiteUrl } = urlsOf(roaster);
			return ctx.db.insert("roasters", {
				city: roaster.city,
				claimed: false,
				domain: roaster.domain,
				name: roaster.name,
				productPageUrl,
				slug: slugifyDomain(roaster.domain),
				source: "curated",
				state: roaster.state,
				status: "pending",
				websiteUrl,
			});
		})
	);
	await Promise.all(
		roasterIds.map((roasterId, index) =>
			ctx.db.insert("crawlSources", {
				cadenceMinutes: cadenceOf(fresh[index]),
				consecutiveFailures: 0,
				health: "watching",
				mode: "products_json",
				nextCrawlDueAt: now,
				roasterId,
			})
		)
	);

	return {
		inserted: roasterIds.length,
		skipped: seeds.length - roasterIds.length,
	};
};

export const seedCuratedRoasters = internalMutation({
	args: {},
	handler: (ctx) => seedRoasters(ctx, isDemo() ? demoRoasters : SEED_ROASTERS),
	returns: v.object({ inserted: v.number(), skipped: v.number() }),
});

// Only an explicit catalog refresh may spend Firecrawl credits on product pages.
export const refreshDemoCatalog = async (
	ctx: MutationCtx,
	includeProductPages = false
) => {
	if (!isDemo()) {
		throw new Error("Demo deployment required");
	}
	const now = Date.now();
	const groups = await Promise.all(
		(["active", "pending"] as const).map((status) =>
			ctx.db
				.query("roasters")
				.withIndex("by_status_and_state", (q) => q.eq("status", status))
				.take(DEMO_SHOP_LIMIT)
		)
	);
	const selected = await Promise.all(
		groups.flat().map(async (roaster) => {
			if (
				roaster.source === "curated"
					? !DEMO_DOMAINS.has(roaster.domain)
					: roaster.status !== "active"
			) {
				return null;
			}
			const source = await ctx.db
				.query("crawlSources")
				.withIndex("by_roaster_id", (q) => q.eq("roasterId", roaster._id))
				.unique();
			if (
				!source ||
				(roaster.source === "curated" && source.mode !== "products_json") ||
				(!includeProductPages && source.mode === "product_pages") ||
				isCrawlRunning(source, now) ||
				(source.lastCheckedAt !== undefined &&
					now - source.lastCheckedAt < 10 * 60_000)
			) {
				return null;
			}
			return source;
		})
	);
	const sources = selected.filter((source) => source !== null);
	if (!sources.length) {
		return 0;
	}
	await requireDemoChecks(ctx, sources.length);
	await Promise.all(sources.map((source) => startCrawl(ctx, source, now)));
	return sources.length;
};

export const refreshDemo = internalMutation({
	args: {},
	handler: async (ctx) => {
		if (!isDemo()) {
			throw new Error("Demo deployment required");
		}
		await seedRoasters(ctx, demoRoasters);
		return refreshDemoCatalog(ctx, true);
	},
	returns: v.number(),
});

export const refreshAsPresenter = mutation({
	args: {},
	handler: async (ctx) => {
		assertWritable();
		await requireUserId(ctx);
		return refreshDemoCatalog(ctx, true);
	},
	returns: v.number(),
});

/**
 * Operator tool (#33): bring an existing deployment's crawl sources onto the
 * seed cadence table. Matches roasters by slug; a roaster not in the table
 * keeps whatever cadence it has. Idempotent.
 */
export const applySeedCadence = internalMutation({
	args: {},
	handler: async (ctx) => {
		const results = await Promise.all(
			SEED_ROASTERS.map(async (seed) => {
				const roaster = await ctx.db
					.query("roasters")
					.withIndex("by_slug", (q) => q.eq("slug", slugifyDomain(seed.domain)))
					.unique();
				if (roaster === null) {
					return "missing";
				}
				const source = await ctx.db
					.query("crawlSources")
					.withIndex("by_roaster_id", (q) => q.eq("roasterId", roaster._id))
					.unique();
				if (source === null) {
					return "missing";
				}
				const cadenceMinutes = cadenceOf(seed);
				if (source.cadenceMinutes === cadenceMinutes) {
					return "unchanged";
				}
				await ctx.db.patch(source._id, { cadenceMinutes });
				return "patched";
			})
		);
		return {
			patched: results.filter((result) => result === "patched").length,
			unchanged: results.filter((result) => result === "unchanged").length,
		};
	},
	returns: v.object({ patched: v.number(), unchanged: v.number() }),
});

/**
 * Operator tool: bring an existing deployment's roaster shop URLs onto the
 * seed table (a table fix such as the 17abf56 paste that gave La Colombe
 * Passenger's www host). Matches roasters by slug; a roaster not in the
 * table keeps its URLs. Idempotent.
 */
export const applySeedUrls = internalMutation({
	args: {},
	handler: async (ctx) => {
		const results = await Promise.all(
			SEED_ROASTERS.map(async (seed) => {
				const roaster = await ctx.db
					.query("roasters")
					.withIndex("by_slug", (q) => q.eq("slug", slugifyDomain(seed.domain)))
					.unique();
				if (roaster === null) {
					return "missing";
				}
				const urls = urlsOf(seed);
				if (
					roaster.websiteUrl === urls.websiteUrl &&
					roaster.productPageUrl === urls.productPageUrl
				) {
					return "unchanged";
				}
				await ctx.db.patch(roaster._id, urls);
				return "patched";
			})
		);
		return {
			patched: results.filter((result) => result === "patched").length,
			unchanged: results.filter((result) => result === "unchanged").length,
		};
	},
	returns: v.object({ patched: v.number(), unchanged: v.number() }),
});
