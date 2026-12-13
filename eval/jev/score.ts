import type { PageFacts } from "../../packages/backend/convex/lotFacts";

export const openFields = [
	"elevation",
	"process",
	"region",
	"producer",
	"tastingNotes",
] as const;
export const closedFields = [
	"originCountry",
	"processFamily",
	"altitudeBand",
	"roastLevelBand",
] as const;

type Open = (typeof openFields)[number];
type Closed = (typeof closedFields)[number];

export const names: Record<Open | Closed, string> = {
	elevation: "Elevation",
	process: "Process wording",
	region: "Region",
	producer: "Producer",
	tastingNotes: "Tasting notes",
	originCountry: "Origin country",
	processFamily: "Process family",
	altitudeBand: "Altitude band",
	roastLevelBand: "Roast level",
};

interface Reference {
	id: number;
	title: string;
	shop: string;
	coffee: boolean;
	open?: Record<Open, string[]>;
	closed?: Record<Closed, string>;
}

export interface Prediction {
	id: number;
	classified: boolean;
	questions?: number;
	choices?: Record<string, string>;
	facts?: PageFacts;
}

const normalize = (field: Open, raw: string) => {
	const value = raw
		.normalize("NFKD")
		.replaceAll(/\p{M}/gu, "")
		.toLowerCase()
		.trim();
	if (field === "elevation") {
		return value
			.replaceAll(/,(?=\d{3}\b)/gu, "")
			.replace(
				/\s*(?:masl|mamsl|m|meters|metres)(?: above sea level)?\.?$/u,
				""
			)
			.replace(/\s*(?:to|[-–—])\s*/u, "-")
			.replace(/^~\s*/u, "");
	}
	return value.replaceAll(/[^\p{L}\p{N}]+/gu, " ").trim();
};

const unique = (field: Open, values: string[]) =>
	new Map(values.map((value) => [normalize(field, value), value]));

export const compareValues = (
	field: Open,
	labels: string[],
	prediction: string | string[] | undefined
) => {
	let values: string[] = [];
	if (typeof prediction === "string") {
		values =
			field === "region"
				? prediction
						.split(",")
						.map((s) => s.trim())
						.filter(Boolean)
				: [prediction];
	} else if (prediction) {
		values = prediction;
	}
	const reference = unique(field, labels);
	const actual = unique(field, values);
	const extra = [...actual]
		.filter(([key]) => !reference.has(key))
		.map(([, value]) => value);
	const missing = [...reference]
		.filter(([key]) => !actual.has(key))
		.map(([, value]) => value);
	return {
		extra,
		missing,
		hits: reference.size - missing.length,
		expected: [...reference.values()],
		actual: [...actual.values()],
	};
};

const ratio = (count: number, total: number) =>
	total === 0 ? null : count / total;
export const evaluate = (reference: Reference[], run: Prediction[]) => {
	const predictions = new Map(run.map((p) => [p.id, p]));
	if (
		predictions.size !== reference.length ||
		run.length !== reference.length ||
		new Set(reference.map((p) => p.id)).size !== reference.length
	) {
		throw new Error(
			"Benchmark requires one prediction per distinct reference ID."
		);
	}
	const items = reference.map((row) => {
		const prediction = predictions.get(row.id);
		if (!prediction) {
			throw new Error(`Missing item ${row.id}`);
		}
		return { ...row, prediction };
	});
	const coffees = items
		.filter((item) => item.coffee)
		.map(({ open, closed, prediction, id, title, shop }) => {
			const { choices, facts, questions } = prediction;
			if (!open || !closed || !facts || !choices || !questions) {
				throw new Error(`Incomplete coffee read ${id}`);
			}
			return { open, closed, choices, facts, questions, id, title, shop };
		});
	const open = openFields.map((field) => {
		const checks = coffees.map(({ title, id, shop, open: labels, facts }) => ({
			title,
			id,
			shop,
			...compareValues(
				field,
				labels[field],
				field === "producer"
					? (facts.producers ?? facts.producer)
					: facts[field]
			),
		}));
		const hits = checks.reduce((n, c) => n + c.hits, 0);
		const extra = checks.reduce((n, c) => n + c.extra.length, 0);
		const missing = checks.reduce((n, c) => n + c.missing.length, 0);
		return {
			field,
			checks,
			hits,
			extra,
			missing,
			precision: ratio(hits, hits + extra),
			recall: ratio(hits, hits + missing),
		};
	});
	const closed = closedFields.map((field) => {
		const checks = coffees.map(
			({ title, id, shop, closed: labels, choices }) => {
				const expected = labels[field];
				const actual = choices[field];
				if (!actual || !expected) {
					throw new Error(`Missing ${field} for ${id}`);
				}
				return {
					id,
					title,
					shop,
					expected,
					actual,
					correct: expected === actual,
				};
			}
		);
		const hits = checks.filter((c) => c.correct).length;
		return {
			field,
			checks,
			hits,
			correctAbsent: checks.filter(
				(c) => c.correct && c.expected === "not_stated"
			).length,
			accuracy: ratio(hits, checks.length),
		};
	});
	return {
		open,
		closed,
		items,
		coffees: coffees.length,
		questions: coffees.reduce((n, c) => n + c.questions, 0),
		gateHits: items.filter((item) => item.coffee === item.prediction.classified)
			.length,
	};
};

export const percent = (value: number | null) =>
	value === null ? "N/A" : `${(100 * value).toFixed(1)}%`;
