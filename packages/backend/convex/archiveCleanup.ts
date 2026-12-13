// One-off archive cleanup utilities (internal only). Reduces database and
// file-storage footprint on the free tier while keeping the read-only archive
// intact: 20 roasters, their catalog, recent drops, and public tasting logs.

import { v } from "convex/values";

import { internal } from "./_generated/api";
import type { Id, TableNames } from "./_generated/dataModel";
import { internalMutation, internalQuery } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import { ALERT_WORTHY_TYPES } from "./constants";

const DELETE_BATCH = 100;
const ARCHIVED_PRODUCT_BATCH = 25;
const STATS_SCAN_CAP = 5000;
const KEEP_DROPS_PER_ROASTER = 30;
const KEEP_GLOBAL_DROPS = 100;

const UNUSED_TABLES = [
	"pipelineTraces",
	"pipelineRuns",
	"lotClassifierShadow",
	"recommendationEvidence",
	"recommendationRuns",
	"notifications",
	"savedCoffees",
	"localScenes",
] as const;

const ALL_APP_TABLES = [
	"rawCaptures",
	"pipelineTraces",
	"pipelineRuns",
	"lotClassifierShadow",
	"recommendationEvidence",
	"recommendationRuns",
	"notifications",
	"savedCoffees",
	"localScenes",
	"dropEvents",
	"productVariants",
	"products",
	"logs",
	"watches",
	"crawlSources",
	"roasters",
	"handleRedirects",
	"users",
	"appConfig",
] as const satisfies readonly TableNames[];

const tableNameValidator = v.union(
	...ALL_APP_TABLES.map((name) => v.literal(name))
);

/** Count documents (up to STATS_SCAN_CAP) in one table. */
export const tableStats = internalQuery({
	args: { table: tableNameValidator },
	handler: async (ctx, args) => {
		let count = 0;
		let truncated = false;
		for await (const _doc of ctx.db.query(args.table)) {
			count += 1;
			if (count >= STATS_SCAN_CAP) {
				truncated = true;
				break;
			}
		}
		return { count, table: args.table, truncated };
	},
	returns: v.object({
		count: v.number(),
		table: v.string(),
		truncated: v.boolean(),
	}),
});

/** Count files and total bytes in the deployment's root `_storage` table. */
export const storageStats = internalQuery({
	args: {},
	handler: async (ctx) => {
		let count = 0;
		let totalBytes = 0;
		let truncated = false;
		for await (const file of ctx.db.system.query("_storage")) {
			count += 1;
			totalBytes += file.size;
			if (count >= STATS_SCAN_CAP) {
				truncated = true;
				break;
			}
		}
		return { count, totalBytes, truncated };
	},
	returns: v.object({
		count: v.number(),
		totalBytes: v.number(),
		truncated: v.boolean(),
	}),
});

interface StepResult {
	deleted: number;
	done: boolean;
	stage: string;
}

const deleteTableBatch = async (
	ctx: MutationCtx,
	table: TableNames
): Promise<number> => {
	const rows = await ctx.db.query(table).take(DELETE_BATCH);
	await Promise.all(rows.map((row) => ctx.db.delete(table, row._id)));
	return rows.length;
};

const clearRawCapturesBatch = async (ctx: MutationCtx): Promise<StepResult> => {
	const captures = await ctx.db.query("rawCaptures").take(DELETE_BATCH);
	await Promise.all(
		captures.map(async (capture) => {
			try {
				await ctx.storage.delete(capture.storageId);
			} catch {
				// Blob already deleted; still remove the metadata row.
			}
			await ctx.db.delete("rawCaptures", capture._id);
		})
	);
	return {
		deleted: captures.length,
		done: captures.length < DELETE_BATCH,
		stage: "rawCaptures",
	};
};

const clearRootStorageBatch = async (ctx: MutationCtx): Promise<StepResult> => {
	const files = await ctx.db.system.query("_storage").take(DELETE_BATCH);
	await Promise.all(files.map((file) => ctx.storage.delete(file._id)));
	return {
		deleted: files.length,
		done: files.length < DELETE_BATCH,
		stage: "_storage",
	};
};

const clearNonAlertDropsBatch = async (
	ctx: MutationCtx
): Promise<StepResult> => {
	const soldOut = await ctx.db
		.query("dropEvents")
		.withIndex("by_type_and_detected_at", (q) => q.eq("type", "sold_out"))
		.take(DELETE_BATCH);
	await Promise.all(
		soldOut.map((event) => ctx.db.delete("dropEvents", event._id))
	);
	if (soldOut.length === DELETE_BATCH) {
		return {
			deleted: soldOut.length,
			done: false,
			stage: "dropEvents:sold_out",
		};
	}
	const priceRise = await ctx.db
		.query("dropEvents")
		.withIndex("by_type_and_detected_at", (q) => q.eq("type", "price_rise"))
		.take(DELETE_BATCH);
	await Promise.all(
		priceRise.map((event) => ctx.db.delete("dropEvents", event._id))
	);
	return {
		deleted: soldOut.length + priceRise.length,
		done: priceRise.length < DELETE_BATCH,
		stage: "dropEvents:non_alert",
	};
};

const buildKeptDropIds = async (
	ctx: MutationCtx,
	roasterIds: Id<"roasters">[]
): Promise<Set<Id<"dropEvents">>> => {
	const keep = new Set<Id<"dropEvents">>();
	const globalByType = await Promise.all(
		ALERT_WORTHY_TYPES.map((type) =>
			ctx.db
				.query("dropEvents")
				.withIndex("by_type_and_detected_at", (q) => q.eq("type", type))
				.order("desc")
				.take(KEEP_GLOBAL_DROPS)
		)
	);
	for (const event of globalByType.flat()) {
		keep.add(event._id);
	}

	const perRoaster = await Promise.all(
		roasterIds.map((roasterId) =>
			ctx.db
				.query("dropEvents")
				.withIndex("by_roaster_and_detected_at", (q) =>
					q.eq("roasterId", roasterId)
				)
				.order("desc")
				.take(KEEP_DROPS_PER_ROASTER)
		)
	);
	for (const event of perRoaster.flat()) {
		keep.add(event._id);
	}
	return keep;
};

const trimOldAlertDropsBatch = async (
	ctx: MutationCtx
): Promise<StepResult> => {
	const roasters = await ctx.db.query("roasters").take(200);
	const roasterIds = roasters.map((roaster) => roaster._id);
	const keep = await buildKeptDropIds(ctx, roasterIds);
	const oldestPerRoaster = await Promise.all(
		roasterIds.map((roasterId) =>
			ctx.db
				.query("dropEvents")
				.withIndex("by_roaster_and_detected_at", (q) =>
					q.eq("roasterId", roasterId)
				)
				.order("asc")
				.take(DELETE_BATCH)
		)
	);
	const toDelete = oldestPerRoaster
		.flat()
		.filter((event) => !keep.has(event._id))
		.slice(0, DELETE_BATCH);
	await Promise.all(
		toDelete.map((event) => ctx.db.delete("dropEvents", event._id))
	);
	return {
		deleted: toDelete.length,
		done: toDelete.length < DELETE_BATCH,
		stage: "dropEvents:trim",
	};
};

const clearArchivedProductsBatch = async (
	ctx: MutationCtx
): Promise<StepResult> => {
	const protectedProducts = new Set<Id<"products">>();
	for await (const log of ctx.db.query("logs")) {
		protectedProducts.add(log.productId);
	}
	for await (const event of ctx.db.query("dropEvents")) {
		protectedProducts.add(event.productId);
	}

	const roasters = await ctx.db.query("roasters").take(200);
	const archivedPerRoaster = await Promise.all(
		roasters.map((roaster) =>
			ctx.db
				.query("products")
				.withIndex("by_roaster_and_status_and_last_seen_at", (q) =>
					q.eq("roasterId", roaster._id).eq("status", "archived")
				)
				.take(ARCHIVED_PRODUCT_BATCH)
		)
	);
	const toDelete = archivedPerRoaster
		.flat()
		.filter((product) => !protectedProducts.has(product._id))
		.slice(0, ARCHIVED_PRODUCT_BATCH);

	await Promise.all(
		toDelete.map(async (product) => {
			const variants = await ctx.db
				.query("productVariants")
				.withIndex("by_product_id", (q) => q.eq("productId", product._id))
				.take(200);
			await Promise.all(
				variants.map((variant) => ctx.db.delete("productVariants", variant._id))
			);
			await ctx.db.delete("products", product._id);
		})
	);
	return {
		deleted: toDelete.length,
		done: toDelete.length < ARCHIVED_PRODUCT_BATCH,
		stage: "products:archived",
	};
};

const runCleanupStep = async (
	ctx: MutationCtx,
	step: number
): Promise<StepResult | null> => {
	if (step === 0) {
		return clearRawCapturesBatch(ctx);
	}
	if (step === 1) {
		return clearRootStorageBatch(ctx);
	}
	const table = UNUSED_TABLES[step - 2];
	if (table !== undefined) {
		const deleted = await deleteTableBatch(ctx, table);
		return { deleted, done: deleted < DELETE_BATCH, stage: table };
	}
	const nonAlertStep = 2 + UNUSED_TABLES.length;
	if (step === nonAlertStep) {
		return clearNonAlertDropsBatch(ctx);
	}
	if (step === nonAlertStep + 1) {
		return trimOldAlertDropsBatch(ctx);
	}
	if (step === nonAlertStep + 2) {
		return clearArchivedProductsBatch(ctx);
	}
	return null;
};

/**
 * Wipe all `rawCaptures`, all orphaned root `_storage` blobs, every unused
 * diagnostic table, non-alert dropEvents, old excess dropEvents, and
 * unreferenced archived products + variants in self-scheduling batches.
 */
export const clearUnusedStep = internalMutation({
	args: { step: v.optional(v.number()) },
	handler: async (ctx, args) => {
		const step = args.step ?? 0;
		const result = await runCleanupStep(ctx, step);
		if (result === null) {
			return { deleted: 0, stage: "done" };
		}
		const nextStep = result.done ? step + 1 : step;
		const lastStep = 4 + UNUSED_TABLES.length;
		if (nextStep <= lastStep) {
			await ctx.scheduler.runAfter(0, internal.archiveCleanup.clearUnusedStep, {
				step: nextStep,
			});
		}
		return { deleted: result.deleted, stage: result.stage };
	},
	returns: v.object({
		deleted: v.number(),
		stage: v.string(),
	}),
});

/**
 * Clear every app table and root `_storage` file in batches. Intended for the
 * unused dev deployment so it consumes zero free-tier storage.
 */
export const wipeAllStep = internalMutation({
	args: {
		confirmWipeAll: v.literal("YES_WIPE_EVERYTHING"),
		step: v.optional(v.number()),
	},
	handler: async (ctx, args) => {
		const step = args.step ?? 0;
		const table = ALL_APP_TABLES[step];
		if (table !== undefined) {
			const deleted = await deleteTableBatch(ctx, table);
			const nextStep = deleted === DELETE_BATCH ? step : step + 1;
			await ctx.scheduler.runAfter(0, internal.archiveCleanup.wipeAllStep, {
				confirmWipeAll: args.confirmWipeAll,
				step: nextStep,
			});
			return { deleted, stage: table };
		}
		if (step === ALL_APP_TABLES.length) {
			const files = await ctx.db.system.query("_storage").take(DELETE_BATCH);
			await Promise.all(files.map((file) => ctx.storage.delete(file._id)));
			if (files.length === DELETE_BATCH) {
				await ctx.scheduler.runAfter(0, internal.archiveCleanup.wipeAllStep, {
					confirmWipeAll: args.confirmWipeAll,
					step,
				});
			}
			return { deleted: files.length, stage: "_storage" };
		}
		return { deleted: 0, stage: "done" };
	},
	returns: v.object({
		deleted: v.number(),
		stage: v.string(),
	}),
});
