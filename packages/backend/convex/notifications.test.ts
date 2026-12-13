/// <reference types="vite/client" />
import agentmailTest from "@agentmail/convex/test";
import { register as registerWorkpool } from "@convex-dev/workpool/test";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { INBOX_CLAIM_TTL_MS } from "./constants";
import { alertBody, alertSubject, formatPrice } from "./notifications";
import schema from "./schema";
import { asUser } from "./test.helpers";

const jsonResponse = (body: unknown): Response =>
	Response.json(body, { headers: { "content-type": "application/json" } });

const modules = import.meta.glob("./**/*.ts");

// The agentmail package's own test glob finds no "_generated" anchor (it
// ships that dir as .js only), so build the module map here from the real
// package files instead of reusing agentmailTest.modules.
const agentmailModules = import.meta.glob(
	"../node_modules/@agentmail/convex/src/component/**/*.*s"
);

const email = {
	lotHandle: "mullugeta",
	newPriceCents: 3500,
	oldPriceCents: null,
	productName: "Ethiopia Mullugeta Muntasha",
	roasterName: "Sey",
	roasterSlug: "sey",
	siteOrigin: "https://nouveau.example.com",
	summary: null,
	variantGrams: 250,
	variantName: "250g",
} as const;

describe("alert email template", () => {
	test("formatPrice keeps whole dollars whole", () => {
		expect(formatPrice(3500)).toBe("$35");
		expect(formatPrice(2750)).toBe("$27.50");
	});

	test("subjects follow the locked §8.2 variants", () => {
		expect(alertSubject({ ...email, type: "new" })).toBe(
			"New at Sey: Ethiopia Mullugeta Muntasha — $35"
		);
		expect(alertSubject({ ...email, type: "back_in_stock" })).toBe(
			"Back at Sey: Ethiopia Mullugeta Muntasha — $35"
		);
		expect(
			alertSubject({
				...email,
				newPriceCents: 2800,
				oldPriceCents: 4000,
				type: "price_drop",
			})
		).toBe("Price drop at Sey: $40 → $28");
	});

	test("body carries lead, summary slot, lot link and mute footer", () => {
		const text = alertBody({
			...email,
			summary: "Washed lot, jasmine and apricot.",
			type: "new",
		});
		expect(text).toContain(
			"Sey just dropped Ethiopia Mullugeta Muntasha (250g)."
		);
		expect(text).toContain("Washed lot, jasmine and apricot.");
		expect(text).toContain(
			"250g · $35 · See the lot: https://nouveau.example.com/roaster/sey/mullugeta"
		);
		expect(text).toContain(
			"Roaster page: https://nouveau.example.com/roaster/sey"
		);
		expect(text).toContain(
			"You're watching Sey. Mute this roaster: https://nouveau.example.com/settings/alerts"
		);
		expect(text).toContain(
			"Alert settings: https://nouveau.example.com/settings/alerts"
		);
	});

	test("summary slot is omitted when there is no summary", () => {
		const text = alertBody({ ...email, type: "new" });
		expect(text).not.toContain("Tasting");
		expect(text.split("\n\n").length).toBe(4);
	});

	test("price drop body cites the move", () => {
		const text = alertBody({
			...email,
			newPriceCents: 2800,
			oldPriceCents: 4000,
			type: "price_drop",
		});
		expect(text).toContain(
			"Ethiopia Mullugeta Muntasha (250g) dropped from $40 to $28 at Sey."
		);
		expect(text).toContain("250g · $28 · See the lot");
	});
});

interface FanoutFixture {
	dropEventId: Id<"dropEvents">;
	t: ReturnType<typeof convexTest>;
	userId: Id<"users">;
}

const sharedInbox = {
	address: "alerts@agentmail.to",
	inboxId: "inb_shared",
};

const inboxResponse = {
	email: "provisioned@agentmail.to",
	inbox_id: "inb_provisioned",
};

const setupFanout = async (
	watch: { muted?: boolean } = {},
	options: { withAlertInbox?: boolean } = {}
): Promise<Omit<FanoutFixture, "roasterId">> => {
	const t = convexTest(schema, modules);
	t.registerComponent("agentmail", agentmailTest.schema, agentmailModules);
	registerWorkpool(t, "agentmail/sendPool");
	registerWorkpool(t, "agentmail/callbackPool");
	const ids = await t.run(async (ctx) => {
		if (options.withAlertInbox !== false) {
			await ctx.db.insert("appConfig", { alertInbox: sharedInbox });
		}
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
		const user = await ctx.db.insert("users", {
			email: "watcher@example.com",
			providerAccountId: "google-123",
		});
		const product = await ctx.db.insert("products", {
			externalId: "p1",
			firstSeenAt: 1000,
			handle: "mullugeta",
			lastSeenAt: 1000,
			missedCrawls: 0,
			name: "Ethiopia Mullugeta Muntasha",
			roasterId: roaster,
			status: "current",
		});
		const variant = await ctx.db.insert("productVariants", {
			available: true,
			grams: 250,
			name: "250g",
			priceCents: 3500,
			productId: product,
		});
		await ctx.db.insert("watches", {
			muted: watch.muted ?? false,
			roasterId: roaster,
			userId: user,
		});
		const dropEventId = await ctx.db.insert("dropEvents", {
			detectedAt: 2000,
			newPriceCents: 3500,
			productId: product,
			roasterId: roaster,
			type: "new",
			variantId: variant,
		});
		return { dropEventId, roaster, user };
	});
	return {
		dropEventId: ids.dropEventId,
		t,
		userId: ids.user,
	};
};

describe("alert fanout", () => {
	beforeEach(() => {
		// performSend reads the API key from the deployment env.
		process.env.AGENTMAIL_API_KEY = "test-key";
		process.env.ALERT_EMAILS_ENABLED = "true";
		vi.useFakeTimers();
	});

	afterEach(() => {
		delete process.env.AGENTMAIL_API_KEY;
		delete process.env.ALERT_EMAILS_ENABLED;
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	test("with alert emails disabled, nothing sends and no ledger row is written", async () => {
		delete process.env.ALERT_EMAILS_ENABLED;
		const fetchSpy = vi.fn();
		vi.stubGlobal("fetch", fetchSpy);
		const { dropEventId, t } = await setupFanout();

		await t.mutation(internal.notifications.fanoutEvent, {
			eventId: dropEventId,
		});

		const rows = await t.run((ctx) => ctx.db.query("notifications").collect());
		expect(rows).toHaveLength(0);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	test("a new event enqueues one email and writes the ledger row", async () => {
		const fetchSpy = vi
			.fn()
			.mockResolvedValue(jsonResponse({ message_id: "m1", thread_id: "t1" }));
		vi.stubGlobal("fetch", fetchSpy);
		const { dropEventId, t, userId } = await setupFanout();

		await t.mutation(internal.notifications.fanoutEvent, {
			eventId: dropEventId,
		});

		const rows = await t.run((ctx) => ctx.db.query("notifications").collect());
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			deliveryStatus: "pending",
			dropEventId,
			userId,
		});
		expect(rows[0]?.outboundId).toBeTruthy();

		await t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(fetchSpy).toHaveBeenCalledTimes(1);

		// The delivery footer reads the live component lifecycle.
		const feed = await asUser(t, userId).query(api.feed.personalizedFeed, {});
		expect(feed).toHaveLength(1);
		expect(feed[0]).toMatchObject({
			deliveryStatus: "sent",
			productName: "Ethiopia Mullugeta Muntasha",
			roasterName: "Sey",
		});
	});

	test("the ledger row is the one-email-per-event guard", async () => {
		vi.stubGlobal(
			"fetch",
			vi
				.fn()
				.mockResolvedValue(jsonResponse({ message_id: "m1", thread_id: "t1" }))
		);
		const { dropEventId, t } = await setupFanout();
		await t.mutation(internal.notifications.fanoutEvent, {
			eventId: dropEventId,
		});
		await t.mutation(internal.notifications.fanoutEvent, {
			eventId: dropEventId,
		});
		const rows = await t.run((ctx) => ctx.db.query("notifications").collect());
		expect(rows).toHaveLength(1);
		await t.finishAllScheduledFunctions(vi.runAllTimers);
	});

	test("muted watches and users without an email get no alert", async () => {
		const muted = await setupFanout({ muted: true });
		await muted.t.mutation(internal.notifications.fanoutEvent, {
			eventId: muted.dropEventId,
		});
		const noEmail = await setupFanout();
		await noEmail.t.run(async (ctx) => {
			const user = await ctx.db.get(noEmail.userId);
			if (user !== null) {
				await ctx.db.patch(user._id, { email: undefined });
			}
		});
		await noEmail.t.mutation(internal.notifications.fanoutEvent, {
			eventId: noEmail.dropEventId,
		});
		await Promise.all(
			[muted, noEmail].map(async (fixture) => {
				const rows = await fixture.t.run((ctx) =>
					ctx.db.query("notifications").collect()
				);
				expect(rows).toHaveLength(0);
			})
		);
		await muted.t.finishAllScheduledFunctions(vi.runAllTimers);
	});

	test("with no shared inbox yet, nothing sends and provisioning is scheduled", async () => {
		const fetchSpy = vi.fn().mockResolvedValue(jsonResponse(inboxResponse));
		vi.stubGlobal("fetch", fetchSpy);
		const fixture = await setupFanout({}, { withAlertInbox: false });

		await fixture.t.mutation(internal.notifications.fanoutEvent, {
			eventId: fixture.dropEventId,
		});

		const rows = await fixture.t.run((ctx) =>
			ctx.db.query("notifications").collect()
		);
		expect(rows).toHaveLength(0);

		// The scheduled provisioning action creates the inbox (the only fetch);
		// the next event's fanout is the one that sends.
		await fixture.t.finishAllScheduledFunctions(vi.runAllTimers);
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		const config = await fixture.t.run((ctx) =>
			ctx.db.query("appConfig").unique()
		);
		expect(config?.alertInbox).toMatchObject({ inboxId: "inb_provisioned" });
	});

	test("non-alert-worthy event types never fan out", async () => {
		const fixture = await setupFanout();
		await fixture.t.run(async (ctx) => {
			const event = await ctx.db.get(fixture.dropEventId);
			if (event !== null) {
				await ctx.db.patch(event._id, { type: "sold_out" });
			}
		});
		await fixture.t.mutation(internal.notifications.fanoutEvent, {
			eventId: fixture.dropEventId,
		});
		const rows = await fixture.t.run((ctx) =>
			ctx.db.query("notifications").collect()
		);
		expect(rows).toHaveLength(0);
	});
});

interface ProvisionFixture {
	t: ReturnType<typeof convexTest>;
}

// An empty fixture: provisioning state lives on the singleton appConfig row,
// which starts absent.
const setupProvisioning = (): ProvisionFixture => {
	const t = convexTest(schema, modules);
	t.registerComponent("agentmail", agentmailTest.schema, agentmailModules);
	registerWorkpool(t, "agentmail/sendPool");
	registerWorkpool(t, "agentmail/callbackPool");
	return { t };
};

describe("shared inbox provisioning race", () => {
	beforeEach(() => {
		process.env.AGENTMAIL_API_KEY = "test-key";
	});

	afterEach(() => {
		delete process.env.AGENTMAIL_API_KEY;
		vi.restoreAllMocks();
	});

	test("two concurrent provisions call AgentMail once and clear the claim", async () => {
		const fetchSpy = vi.fn().mockResolvedValue(jsonResponse(inboxResponse));
		vi.stubGlobal("fetch", fetchSpy);
		const { t } = await setupProvisioning();

		await Promise.all([
			t.action(internal.notifications.provisionAlertInbox, {}),
			t.action(internal.notifications.provisionAlertInbox, {}),
		]);

		expect(fetchSpy).toHaveBeenCalledTimes(1);
		const config = await t.run((ctx) => ctx.db.query("appConfig").unique());
		expect(config?.alertInbox).toMatchObject({
			address: inboxResponse.email,
			inboxId: inboxResponse.inbox_id,
		});
		expect(config?.alertInboxClaimedAt).toBeUndefined();
	});

	test("a live claim blocks provisioning; an expired claim lets a retry through", async () => {
		const fetchSpy = vi.fn().mockResolvedValue(jsonResponse(inboxResponse));
		vi.stubGlobal("fetch", fetchSpy);
		const { t } = await setupProvisioning();

		// Someone else claimed a moment ago: this run must stand down.
		await t.run(async (ctx) => {
			await ctx.db.insert("appConfig", {
				alertInboxClaimedAt: Date.now() - (INBOX_CLAIM_TTL_MS - 1000),
			});
		});
		await t.action(internal.notifications.provisionAlertInbox, {});
		expect(fetchSpy).not.toHaveBeenCalled();

		// The claim is stale (its action died before releasing): retake it.
		await t.run(async (ctx) => {
			const config = await ctx.db.query("appConfig").unique();
			if (config !== null) {
				await ctx.db.patch(config._id, {
					alertInboxClaimedAt: Date.now() - (INBOX_CLAIM_TTL_MS + 1000),
				});
			}
		});
		await t.action(internal.notifications.provisionAlertInbox, {});
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		const config = await t.run((ctx) => ctx.db.query("appConfig").unique());
		expect(config?.alertInbox).toMatchObject({
			inboxId: inboxResponse.inbox_id,
		});
	});

	test("a failed AgentMail call releases the claim so a retry can win", async () => {
		const fetchSpy = vi.fn().mockRejectedValue(new Error("boom"));
		vi.stubGlobal("fetch", fetchSpy);
		const { t } = await setupProvisioning();

		await expect(
			t.action(internal.notifications.provisionAlertInbox, {})
		).rejects.toThrow("boom");
		let config = await t.run((ctx) => ctx.db.query("appConfig").unique());
		expect(config?.alertInbox).toBeUndefined();
		expect(config?.alertInboxClaimedAt).toBeUndefined();

		// The released claim means the retry is not gated on the TTL.
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue(jsonResponse(inboxResponse))
		);
		await t.action(internal.notifications.provisionAlertInbox, {});
		config = await t.run((ctx) => ctx.db.query("appConfig").unique());
		expect(config?.alertInbox).toMatchObject({
			inboxId: inboxResponse.inbox_id,
		});
	});

	test("an inbox pre-created with the pinned username is adopted, not duplicated", async () => {
		// createInbox rejects with the resource-taken conflict; the inbox list
		// shows the console-created inbox under the pinned address.
		const fetchSpy = vi.fn((input: unknown, init?: RequestInit) => {
			if ((init?.method ?? "GET") === "POST") {
				return new Response("username already in use", { status: 409 });
			}
			return jsonResponse({
				count: 1,
				inboxes: [
					{
						email: "nouveau-alerts@agentmail.to",
						inbox_id: "inb_pinned",
					},
				],
			});
		});
		vi.stubGlobal("fetch", fetchSpy);
		const { t } = await setupProvisioning();

		await t.action(internal.notifications.provisionAlertInbox, {});

		const config = await t.run((ctx) => ctx.db.query("appConfig").unique());
		expect(config?.alertInbox).toMatchObject({
			address: "nouveau-alerts@agentmail.to",
			inboxId: "inb_pinned",
		});
		expect(config?.alertInboxClaimedAt).toBeUndefined();
	});

	test("an already-provisioned inbox never calls AgentMail again", async () => {
		const fetchSpy = vi.fn().mockResolvedValue(jsonResponse(inboxResponse));
		vi.stubGlobal("fetch", fetchSpy);
		const { t } = await setupProvisioning();
		await t.run(async (ctx) => {
			await ctx.db.insert("appConfig", {
				alertInbox: {
					address: "existing@agentmail.to",
					inboxId: "inb_existing",
				},
			});
		});

		await t.action(internal.notifications.provisionAlertInbox, {});

		expect(fetchSpy).not.toHaveBeenCalled();
	});
});
