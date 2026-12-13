import { expect, test } from "vitest";

import reference from "../../../../eval/jev/reference.json";
import run from "../../../../eval/jev/run.json";
import { compareValues, evaluate, percent } from "../../../../eval/jev/score";

test("a repeated answer cannot cover two distinct labels or count twice", () => {
	const result = compareValues(
		"tastingNotes",
		["Peach", "white peach"],
		["PEACH", "peach", "honey"]
	);
	expect(result).toMatchObject({
		hits: 1,
		extra: ["honey"],
		missing: ["white peach"],
	});
});

test("only regions split at commas and the country is an extra", () => {
	expect(
		compareValues(
			"region",
			["Tarrazú", "Santa Rosa"],
			"Tarrazu, Santa Rosa, Costa Rica"
		)
	).toMatchObject({ hits: 2, missing: [], extra: ["Costa Rica"] });
	expect(compareValues("producer", ["El Tucán"], "El Tucán, Oaxaca").hits).toBe(
		0
	);
});

test("elevation normalizes units without losing range endpoints", () => {
	expect(
		compareValues("elevation", ["1500-1600"], "1,500 to 1,600 MASL").hits
	).toBe(1);
	expect(compareValues("elevation", ["1500-1600"], "1500 m").hits).toBe(0);
	expect(compareValues("elevation", ["1500"], "1500 ft").hits).toBe(0);
});

test("score only reviewed coffees for Jev and keep the feed gate independent", () => {
	const s = evaluate(reference, run.items.toReversed());
	expect(s.items).toHaveLength(47);
	expect(s.coffees).toBe(35);
	expect(s.closed.every((field) => field.checks.length === 35)).toBe(true);
	const producer = s.open.find((row) => row.field === "producer");
	expect(producer && producer.hits + producer.missing).toBe(55);
	expect(percent(null)).toBe("N/A");
});

test("reject partial, duplicate or invalid predictions instead of inflating scores", () => {
	const rows = run.items;
	expect(() => evaluate(reference, rows.slice(1))).toThrow();
	expect(() => evaluate(reference, [rows[1], ...rows.slice(1)])).toThrow();
	expect(() =>
		evaluate(reference, [{ ...rows[0], choices: {} }, ...rows.slice(1)])
	).toThrow();
});

test("the producer scorer counts distinct accepted names once and keeps the original exact matching rule", () => {
	expect(
		compareValues(
			"producer",
			["Ana Díaz", "Finca Sol"],
			["Ana Diaz", "Ana Díaz", "Finca Sol Estate"]
		)
	).toMatchObject({
		hits: 1,
		extra: ["Finca Sol Estate"],
		missing: ["Finca Sol"],
	});
});
