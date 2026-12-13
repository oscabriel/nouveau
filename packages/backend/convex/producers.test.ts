import { expect, test, vi } from "vitest";

import { parseLotAttributes } from "./extraction";
import { mergedFacts } from "./lotFacts";
import { extractPageFacts } from "./pageFacts";
import { producerCandidates, producerVerdicts } from "./producers";

test("title and prose supply distinct verbatim names, including a farm and its owners", () => {
	const title = "El Mirador, Ana Díaz";
	const text =
		"This coffee was grown by Ana Díaz and Luis Vera at El Mirador Estate.\nAbstract\nProducer: Ana Díaz";
	const candidates = producerCandidates(title, text);
	expect(candidates.map((c) => c.name)).toEqual(
		expect.arrayContaining(["Ana Díaz", "Luis Vera", "El Mirador Estate"])
	);
	expect(candidates.filter((c) => c.name === "Ana Díaz")).toHaveLength(1);
	for (const c of candidates) {
		expect(c.quote).toContain(c.name);
		expect(c.name).not.toBe("Abstract");
	}
});

test("explicit feed producers survive together and a shared surname stays intact", () => {
	const facts = parseLotAttributes({
		tags: [],
		blockText: "Producers: María Paz and Carmen Gómez\nFarm: Las Flores Estate",
	});
	expect(mergedFacts(facts).producers).toEqual([
		"María Paz",
		"Carmen Gómez",
		"Las Flores Estate",
	]);
	expect(
		parseLotAttributes({ tags: [], blockText: "Producer: Pepe & Jose Jijón" })
			.producer
	).toBe("Pepe & Jose Jijón");
});

test("a negative or malformed answer cannot create a name, and aliases are not double counted", () => {
	const candidates = [
		"Las Flores",
		"Las Flores Estate",
		"Otra Finca",
		"Other",
		"New",
		"Missing",
	].map((name) => ({ name, quote: name }));
	const judged = producerVerdicts(candidates, {
		producer_0: { noul: 0.95 },
		producer_1: { noul: 0.88 },
		producer_2: { noul: 0.49 },
		producer_3: { noul: 2 },
		producer_4: { noul: "yes" },
	});
	expect(judged.filter((x) => x.kept).map((x) => x.name)).toEqual([
		"Las Flores Estate",
	]);
	expect(judged).toHaveLength(3);
});

test("one Jev request yields aligned producer answers, probabilities and source excerpts", async () => {
	const fetchMock = vi
		.spyOn(globalThis, "fetch")
		.mockImplementation((_url, init) => {
			const body = JSON.parse(String(init?.body)) as {
				questions: Record<string, { instructions: string }>;
			};
			const answers = Object.fromEntries(
				Object.entries(body.questions)
					.filter(([k]) => k.startsWith("producer_"))
					.map(([k, q]) => [
						k,
						{ noul: q.instructions.includes('"Ana Díaz"') ? 0.92 : 0.55 },
					])
			);
			return Promise.resolve(Response.json({ model: "jev-1.13.0", answers }));
		});
	try {
		const read = await extractPageFacts({
			apiKey: "test",
			name: "Colombia",
			pageText: "Producer: Ana Díaz\nFarm: Finca Lucero",
			url: "snapshot",
		});
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(read.facts.producers).toEqual(["Ana Díaz", "Finca Lucero"]);
		expect(read.confidence.producers).toEqual([0.92, 0.55]);
		expect(read.trace.producerCandidates?.map((p) => p.quote)).toEqual([
			"Producer: Ana Díaz",
			"Farm: Finca Lucero",
		]);
	} finally {
		fetchMock.mockRestore();
	}
});

test("headings, generic labels and leading prepositions cannot become producer names", () => {
	const candidates = producerCandidates(
		"",
		"Producer: PRODUCER IN SANTA BÁRBARA\nFarm: Multiple Farms\nProducer: Association\nAt La Piragua farm we grow coffee."
	);
	expect(candidates.map((c) => c.name)).toEqual([
		"La Piragua farm",
		"La Piragua",
	]);
	expect(
		mergedFacts({ pageFacts: { producer: "PRODUCER IN SANTA BÁRBARA" } })
			.producer
	).toBeNull();
});

test("a generic property suffix does not replace a confirmed name", () => {
	const candidates = ["Las Flores", "Las Flores estate"].map((name) => ({
		name,
		quote: name,
	}));
	const kept = producerVerdicts(candidates, {
		producer_0: { noul: 0.7 },
		producer_1: { noul: 0.8 },
	}).filter((c) => c.kept);
	expect(kept.map((c) => c.name)).toEqual(["Las Flores"]);
});
