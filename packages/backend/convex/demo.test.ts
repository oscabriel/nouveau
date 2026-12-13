/// <reference types="vite/client" />
import { registerCore } from "@convex-dev/auth/test";
import { register as registerRateLimiter } from "@convex-dev/rate-limiter/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "./_generated/api";
import schema from "./schema";
import { asUser } from "./test.helpers";

const modules = import.meta.glob("./**/*.ts");
const presenter = "presenter@example.com";
const account = (email: string, emailVerified = true, id = email) => ({
	method: {
		name: "google" as const,
		profile: { email, emailVerified, id, name: "Presenter" },
	},
});

describe("on-demand demo", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.stubEnv("WRITES_ENABLED", "admin");
		vi.stubEnv("DEMO_PRESENTER", presenter);
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllEnvs();
	});

	test("a user ID without a live Convex Auth session cannot access the demo", async () => {
		const t = convexTest(schema, modules);
		registerCore(t);
		const id = await t.mutation(internal.users.createUser, account(presenter));
		const stale = t.withIdentity({ subject: id });
		expect(await stale.query(api.users.getCurrentUser)).toBeNull();
		await expect(
			stale.mutation(api.users.updateMe, { name: "Nobody" })
		).rejects.toThrow("Sign in required");
	});

	test("only the verified presenter can refresh, including after changing the presenter", async () => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		await Promise.all(
			[account("visitor@example.com"), account(presenter, false)].map(
				async (args) => {
					await expect(
						t.mutation(internal.users.createUser, args)
					).rejects.toThrow("Only the admin");
				}
			)
		);
		const id = await t.mutation(internal.users.createUser, account(presenter));
		const user = asUser(t, id);
		await expect(t.mutation(api.seed.refreshAsPresenter)).rejects.toThrow(
			"Sign in"
		);
		expect(await t.mutation(internal.seed.seedCuratedRoasters)).toMatchObject({
			inserted: 6,
		});
		expect(await user.mutation(api.seed.refreshAsPresenter)).toBe(6);
		expect(await t.mutation(internal.seed.refreshDemo)).toBe(0);
		await user.mutation(api.notifications.ensureAlertInbox);
		const jobs = await t.run((ctx) =>
			ctx.db.system.query("_scheduled_functions").take(7)
		);
		expect(jobs.map((j) => j.name)).toEqual(
			Array.from({ length: 6 }, () => "crawler:crawlSource")
		);
		vi.stubEnv("DEMO_PRESENTER", "another@example.com");
		await expect(user.mutation(api.seed.refreshAsPresenter)).rejects.toThrow(
			"Unknown user"
		);
	});
	test("returning Google accounts must still belong to the verified admin", async () => {
		const t = convexTest(schema, modules);
		const userId = await t.mutation(
			internal.users.createUser,
			account(presenter)
		);
		const signIn = (email: string, verified = true) =>
			t.mutation(internal.users.onSignIn, {
				...account(email, verified, presenter),
				userId,
			});
		expect(await signIn(presenter)).toBeNull();
		await expect(signIn(presenter, false)).rejects.toThrow("Only the admin");
		await expect(signIn("visitor@example.com")).rejects.toThrow(
			"Only the admin"
		);
		vi.stubEnv("DEMO_PRESENTER", "another@example.com");
		await expect(signIn(presenter)).rejects.toThrow("Only the admin");
		await expect(signIn("another@example.com")).rejects.toThrow(
			"cannot sign in"
		);
		vi.stubEnv("DEMO_PRESENTER", "");
		await expect(signIn(presenter)).rejects.toThrow("read-only");
		await expect(
			asUser(t, userId).mutation(api.users.updateMe, { name: "Other" })
		).rejects.toThrow("read-only");
	});

	test("the daily budget stops a fifth full refresh and leaves no new jobs", async () => {
		const t = convexTest(schema, modules);
		registerRateLimiter(t);
		await t.mutation(internal.seed.seedCuratedRoasters);
		const sources = await t.run((ctx) => ctx.db.query("crawlSources").take(6));
		const refresh = async () => {
			await t.run(async (ctx) => {
				await Promise.all(
					sources.map((source) =>
						ctx.db.patch("crawlSources", source._id, {
							runningSince: undefined,
						})
					)
				);
			});
			return t.mutation(internal.seed.refreshDemo);
		};
		for (let i = 0; i < 4; i += 1) {
			// Each round consumes the same quota and resets the previous crawl claims.
			// oxlint-disable-next-line no-await-in-loop
			expect(await refresh()).toBe(6);
		}
		await expect(refresh()).rejects.toThrow("daily limit");
		expect(
			await t.run((ctx) => ctx.db.system.query("_scheduled_functions").take(25))
		).toHaveLength(24);
	});
	test("a baseline has catalog tiles without fake drops or automatic page jobs", async () => {
		const t = convexTest(schema, modules);
		await t.mutation(internal.seed.seedCuratedRoasters);
		const id = await t.run(async (ctx) => {
			const [roaster] = await ctx.db.query("roasters").take(1);
			await ctx.db.patch("roasters", roaster._id, { status: "active" });
			return ctx.db.insert("products", {
				anyAvailable: true,
				externalId: "m",
				firstSeenAt: 1,
				handle: "m",
				imageUrl: "https://example.com/m.jpg",
				lastSeenAt: 1,
				name: "Coffee",
				roasterId: roaster._id,
				status: "current",
			});
		});
		expect(await t.query(api.tiles.ratedTiles, {})).toMatchObject([
			{ id, kind: "catalog" },
		]);
		expect(await t.query(api.feed.globalFeed, {})).toEqual([]);
		expect(await t.mutation(api.pageFacts.request, { lotId: id })).toBe("none");
		expect(
			await t.run((ctx) => ctx.db.system.query("_scheduled_functions").first())
		).toBeNull();
	});
	test("the landing sample alternates shops and skips sold-out, missed and archived lots", async () => {
		const t = convexTest(schema, modules);
		await t.mutation(internal.seed.seedCuratedRoasters);
		await t.run(async (ctx) => {
			const shops = await ctx.db.query("roasters").take(6);
			await Promise.all(
				shops.map(async (shop) => {
					await ctx.db.patch(shop._id, { status: "active" });
					await Promise.all(
						["sold", "missed", "archived", "a", "b", "c", "d"].map(
							(name, index) =>
								ctx.db.insert("products", {
									anyAvailable: name !== "sold",
									externalId: String(9 - index),
									firstSeenAt: 1,
									handle: name,
									lastSeenAt: 10 - index,
									minPriceCents: 2000,
									missedCrawls: name === "missed" ? 1 : 0,
									name,
									roasterId: shop._id,
									status: name === "archived" ? "archived" : "current",
								})
						)
					);
				})
			);
		});
		const rows = await t.query(api.feed.demoCatalog);
		expect(rows).toHaveLength(18);
		expect(new Set(rows.slice(0, 6).map((row) => row.roasterSlug)).size).toBe(
			6
		);
		expect(rows[0]).toMatchObject({
			productName: "a",
			checkedAt: 7,
			minPriceCents: 2000,
			type: "catalog",
		});
		expect(rows.every((row) => ["a", "b", "c"].includes(row.productName))).toBe(
			true
		);
		expect(await t.query(api.feed.globalFeed, {})).toEqual([]);
		vi.unstubAllEnvs();
		expect(await t.query(api.feed.demoCatalog)).toEqual([]);
	});

	test("the demo cannot start on an ordinary deployment", async () => {
		vi.unstubAllEnvs();
		const t = convexTest(schema, modules);
		await expect(t.mutation(internal.seed.refreshDemo)).rejects.toThrow(
			"Demo deployment required"
		);
		expect(await t.run((ctx) => ctx.db.query("roasters").first())).toBeNull();
	});
});
