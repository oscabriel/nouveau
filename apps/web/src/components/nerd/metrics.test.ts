import { expect, test } from "vitest";

import {
	compareFeed,
	durations,
	readingStats,
	repeatedPicks,
	showRecentReads,
} from "./metrics";

test("the median measures timed requests, including zero, independently of batch size", () => {
	const r = readingStats([
		{ questionCount: 45, stages: { jev: 109, page: 2904 } },
		{ questionCount: 1, stages: { jev: 0 } },
		{ questionCount: 12, stages: { page: 10 } },
	]);
	expect(r).toEqual({
		median: 54.5,
		requests: 2,
		questions: 46,
		jev: 109,
		page: 2914,
	});
	expect(readingStats([]).median).toBeNull();
	expect(
		readingStats([65, 109, 77].map((jev) => ({ stages: { jev } }))).median
	).toBe(77);
});

test("elapsed includes untimed work without inventing a duration for a missing stage", () => {
	expect(
		durations({
			startedAt: 100,
			finishedAt: 800,
			stages: { page: 400, jev: 90 },
		})
	).toEqual({ elapsed: 700, other: 210 });
});

test("agreement counts missing and different picks, excluding fields without a reference or question", () => {
	const sample = {
		feed: {
			attributes: [
				{ field: "origin", value: "Kenya" },
				{ field: "variety", value: "SL28" },
				{ field: "producer", value: "Embu" },
				{ field: "region", value: "Nyeri" },
			],
		},
		picks: [
			{ field: "variety", kept: true, cut: "sl28" },
			{ field: "producer", kept: false, line: "Embu" },
			{ field: "region", kept: true, cut: "Nyeri, Kenya" },
			{ field: "process", kept: true, cut: "Washed" },
		],
	};
	expect(compareFeed(sample).map((c) => [c.field, c.match])).toEqual([
		["variety", true],
		["producer", false],
		["region", false],
	]);
	expect(compareFeed({ ...sample, optionCount: 1 })).toEqual([]);
	expect(compareFeed({ picks: sample.picks })).toEqual([]);
});

test("only accepted page values shared across fields need review", () => {
	expect(
		repeatedPicks({
			picks: [
				{ field: "region", cut: "Embu", kept: true },
				{ field: "producer", cut: "EMBU", kept: true },
				{ field: "variety", line: "Embu", kept: false },
			],
		})
	).toEqual([["region", "producer"]]);
});

test("the feed comparison uses accepted names when the single line was discarded", () => {
	const result = compareFeed({
		picks: [{ field: "producer", kept: false }],
		producerCandidates: ["Ana Paz", "Finca Azul", "Other"].map((name, i) => ({
			name,
			kept: i < 2,
			quote: name,
			probability: i < 2 ? 0.9 : 0.1,
		})),
		feed: { attributes: [{ field: "producer", value: "Ana Paz; Finca Azul" }] },
	});
	expect(result).toEqual([
		{
			field: "producer",
			expected: "Ana Paz; Finca Azul",
			actual: "Ana Paz; Finca Azul",
			match: true,
		},
	]);
});

test("a newer catalog read takes priority over an old run unless the URL pins that run", () => {
	const done = { status: "done", updatedAt: 10 };
	expect(showRecentReads(done, 11, false)).toBe(true);
	expect(showRecentReads(done, 11, true)).toBe(false);
	expect(showRecentReads(done, 9, false)).toBe(false);
	for (const status of ["queued", "running"]) {
		expect(showRecentReads({ status, updatedAt: 10 }, 11, false)).toBe(false);
	}
});
