/// <reference types="vite/client" />
import { register as registerAggregate } from "@convex-dev/aggregate/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { api, internal } from "./_generated/api";
import { READ_ONLY_MESSAGE } from "./readOnly";
import schema from "./schema";
import { asUser } from "./test.helpers";

const modules = import.meta.glob("./**/*.ts");

const makeTest = () => {
	const t = convexTest(schema, modules);
	registerAggregate(t, "aggregate");
	return t;
};

describe("read-only archive mode", () => {
	const prior = process.env.WRITES_ENABLED;

	beforeEach(() => {
		delete process.env.WRITES_ENABLED;
	});

	afterEach(() => {
		if (prior === undefined) {
			delete process.env.WRITES_ENABLED;
		} else {
			process.env.WRITES_ENABLED = prior;
		}
	});

	test("pageFacts.request returns none without scheduling a read", async () => {
		const t = makeTest();
		const lotId = await t.run(async (ctx) => {
			const roasterId = await ctx.db.insert("roasters", {
				city: "Brooklyn",
				claimed: false,
				domain: "sey.example.com",
				name: "Sey",
				productPageUrl: "https://sey.example.com/collections/coffee",
				slug: "sey",
				source: "curated",
				state: "NY",
				status: "active",
				websiteUrl: "https://sey.example.com",
			});
			return ctx.db.insert("products", {
				anyAvailable: true,
				externalId: "p1",
				firstSeenAt: 1000,
				handle: "mullugeta",
				lastSeenAt: 1000,
				name: "Ethiopia Mullugeta",
				roasterId,
				status: "current",
			});
		});

		const result = await t.mutation(api.pageFacts.request, { lotId });
		expect(result).toBe("none");

		const product = await t.run((ctx) => ctx.db.get("products", lotId));
		expect(product?.copyFetchedAt).toBeUndefined();
	});

	test("public mutations and new user creation are rejected while reads stay open", async () => {
		const t = makeTest();
		const { lotId, roasterId, userId } = await t.run(async (ctx) => {
			const roaster = await ctx.db.insert("roasters", {
				city: "Brooklyn",
				claimed: false,
				domain: "sey.example.com",
				name: "Sey",
				productPageUrl: "https://sey.example.com/collections/coffee",
				slug: "sey",
				source: "curated",
				state: "NY",
				status: "active",
				websiteUrl: "https://sey.example.com",
			});
			const lot = await ctx.db.insert("products", {
				anyAvailable: true,
				externalId: "p1",
				firstSeenAt: 1000,
				handle: "mullugeta",
				lastSeenAt: 1000,
				name: "Ethiopia Mullugeta",
				roasterId: roaster,
				status: "current",
			});
			const user = await ctx.db.insert("users", {
				handle: "taster",
				name: "Taster",
				providerAccountId: "google|1",
			});
			return { lotId: lot, roasterId: roaster, userId: user };
		});

		const authed = asUser(t, userId);

		await expect(
			authed.mutation(api.watches.watchRoaster, { roasterId })
		).rejects.toThrow(READ_ONLY_MESSAGE);
		await expect(
			authed.mutation(api.savedCoffees.save, { productId: lotId })
		).rejects.toThrow(READ_ONLY_MESSAGE);
		await expect(
			authed.mutation(api.logs.createLog, { productId: lotId, rating: 4 })
		).rejects.toThrow(READ_ONLY_MESSAGE);
		await expect(
			authed.mutation(api.checkNow.requestCheck, { roasterId })
		).rejects.toThrow(READ_ONLY_MESSAGE);
		await expect(
			authed.mutation(api.submissions.submit, {
				city: "Portland",
				name: "Heart",
				state: "OR",
				url: "https://heartroasters.com",
			})
		).rejects.toThrow(READ_ONLY_MESSAGE);
		await expect(
			authed.mutation(api.recommendations.request, {
				includeNotes: false,
				preferences: "washed ethiopian",
				requestKey: "req-12345678",
			})
		).rejects.toThrow(READ_ONLY_MESSAGE);
		await expect(
			authed.mutation(api.nerdStuff.start, { roasterId })
		).rejects.toThrow(READ_ONLY_MESSAGE);
		await expect(
			authed.mutation(api.notifications.ensureAlertInbox, {})
		).rejects.toThrow(READ_ONLY_MESSAGE);
		await expect(
			authed.mutation(api.users.updateMe, { name: "New Name" })
		).rejects.toThrow(READ_ONLY_MESSAGE);
		await expect(
			t.mutation(internal.users.createUser, {
				method: {
					name: "google",
					profile: {
						email: "a@example.com",
						emailVerified: true,
						id: "g2",
						name: "A",
					},
				},
			})
		).rejects.toThrow(READ_ONLY_MESSAGE);

		// Public read queries continue to work.
		const roasters = await t.query(api.roasters.listActive, {});
		expect(roasters).toHaveLength(1);
		const lotPage = await t.query(api.lots.get, {
			lot: "mullugeta",
			roaster: "sey",
		});
		expect(lotPage?.lot.name).toBe("Ethiopia Mullugeta");
	});
});
