import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import reference from "../eval/jev/reference.json";
import saved from "../eval/jev/run.json";
import { evaluate, names, percent } from "../eval/jev/score";
import type { Prediction } from "../eval/jev/score";
import { classifyLot } from "../packages/backend/convex/extraction";
import { JEV_MODEL } from "../packages/backend/convex/jev";
import { extractPageFacts } from "../packages/backend/convex/pageFacts";

const pageSchema = z.object({
	id: z.number(),
	shop: z.string(),
	title: z.string(),
	productType: z.string().nullable(),
	tags: z.array(z.string()),
	pageText: z.string(),
});

const loadPages = async () => {
	const file = path.resolve(
		process.env.JEV_EVAL_PAGES ?? "../jev-think-test/eval/pages.json"
	);
	const pages = z
		.array(pageSchema)
		.parse(JSON.parse(await readFile(file, "utf-8")));
	const byId = new Map(pages.map((p) => [p.id, p]));
	if (byId.size !== pages.length) {
		throw new Error("Duplicate snapshot ID");
	}
	return reference.map((row) => {
		const page = byId.get(row.id);
		if (!page) {
			throw new Error(`Missing snapshot ${row.id}`);
		}
		const { id, shop, title, productType, tags, pageText } = page;
		const hash = createHash("sha256")
			.update(JSON.stringify([id, shop, title, productType, tags, pageText]))
			.digest("hex");
		if (hash !== row.hash) {
			throw new Error(
				`Snapshot ${id} changed. Review the reference before running Jev.`
			);
		}
		return { ...page, coffee: row.coffee };
	});
};

const measure = async () => {
	const pages = await loadPages();
	const apiKey = process.env.TYPESAFE_API_KEY;
	if (!apiKey) {
		throw new Error(
			"The live evaluation needs TYPESAFE_API_KEY in the local environment."
		);
	}
	const items: Prediction[] = [];
	for (const page of pages) {
		const { id, title, pageText } = page;
		const classified = classifyLot(page).isLot;
		if (!page.coffee) {
			items.push({ id, classified });
			continue;
		}
		// oxlint-disable-next-line no-await-in-loop -- Bound paid requests to one in flight and stop at the first failure.
		const { facts, trace, jev } = await extractPageFacts({
			apiKey,
			name: title,
			pageText,
			url: `snapshot ${id}`,
		});
		if (jev !== "answered" || trace.model !== JEV_MODEL) {
			throw new Error(
				`No valid ${JEV_MODEL} response for ${id}. Saved results unchanged.`
			);
		}
		items.push({
			id,
			classified,
			questions: trace.questionCount,
			choices: Object.fromEntries(
				trace.canonical.map((c) => [c.field, c.choice])
			),
			facts,
		});
	}
	return {
		date: new Date().toISOString().slice(0, 10),
		model: JEV_MODEL,
		items,
	};
};

const flag = process.argv.at(2);
if (flag === "--verify") {
	const pages = await loadPages();
	process.stdout.write(`Verified ${pages.length} snapshot hashes.\n`);
} else if (flag !== undefined && flag !== "--live") {
	throw new Error("Usage: bun run eval:jev [--verify | --live]");
}
const run = flag === "--live" ? await measure() : saved;
const score = evaluate(reference, run.items);
if (flag === "--live") {
	await writeFile(
		new URL("../eval/jev/run.json", import.meta.url),
		`${JSON.stringify(run, null, "\t")}\n`
	);
}
process.stdout.write(
	`${[
		`${run.date} · ${run.model} · ${score.coffees} coffee pages · ${score.questions} questions`,
		`Feed classification: ${score.gateHits}/${score.items.length}`,
		...score.closed.map(
			(row) =>
				`${names[row.field]}: ${row.hits}/${row.checks.length} correct (${row.correctAbsent} correct absences)`
		),
		...score.open.map(
			(row) =>
				`${names[row.field]}: precision ${percent(row.precision)}, recall ${percent(row.recall)} (${row.hits} matched, ${row.extra} extra, ${row.missing} missing)`
		),
	].join("\n")}\n`
);
