import type { TraceDraft } from "@nouveau/backend/convex/pipelineTrace";

// A catalog refresh can record traces without starting an interactive run.
export const showRecentReads = (
	run: { status: string; updatedAt: number },
	newest: number | undefined,
	pinned: boolean
) =>
	!pinned &&
	run.status !== "running" &&
	run.status !== "queued" &&
	newest !== undefined &&
	newest > run.updatedAt;

type Reading = Pick<TraceDraft, "stages" | "questionCount">;

export const fieldLabel = (field: string): string =>
	field
		.replaceAll(/(?<lower>[a-z])(?<upper>[A-Z])/gu, "$<lower> $<upper>")
		.toLowerCase()
		.replace("origin country", "origin");

export const durations = ({
	stages,
	startedAt,
	finishedAt,
}: Reading & { startedAt: number; finishedAt?: number }) => {
	if (finishedAt === undefined) {
		return null;
	}
	const elapsed = Math.max(0, finishedAt - startedAt);
	return {
		elapsed,
		other: Math.max(0, elapsed - (stages.page ?? 0) - (stages.jev ?? 0)),
	};
};

export const readingStats = (rows: readonly Reading[]) => {
	const times = rows
		.flatMap((r) => (r.stages.jev === undefined ? [] : [r.stages.jev]))
		.toSorted((a, b) => a - b);
	const mid = Math.floor(times.length / 2);
	const median =
		times.length === 0
			? null
			: (times[mid] + times[Math.floor((times.length - 1) / 2)]) / 2;
	return {
		median,
		requests: times.length,
		questions: rows.reduce(
			(sum, t) =>
				sum + (t.stages.jev === undefined ? 0 : (t.questionCount ?? 0)),
			0
		),
		jev: times.reduce((sum, ms) => sum + ms, 0),
		page: rows.reduce((sum, t) => sum + (t.stages.page ?? 0), 0),
	};
};

type Evidence = Pick<
	TraceDraft,
	"picks" | "optionCount" | "producerCandidates"
> & {
	feed?: { attributes: { field: string; value: string }[] };
};

export const pageValue = (
	trace: Pick<TraceDraft, "producerCandidates" | "picks">,
	field: string
) => {
	if (field === "origin") {
		return trace.picks.find((p) => p.kept && p.field === "region")?.origin;
	}
	if (field === "producer") {
		const names = trace.producerCandidates
			?.filter((c) => c.kept)
			.map((c) => c.name);
		if (names?.length) {
			return names.join("; ");
		}
	}
	return trace.picks.find((p) => p.kept && p.field === field)?.cut;
};

export const compareFeed = (trace: Evidence) => {
	const { feed, picks, optionCount } = trace;
	if (!feed || optionCount === 1) {
		return [];
	}
	return picks.flatMap((pick) => {
		const value = feed.attributes.find((a) => a.field === pick.field)?.value;
		if (!value) {
			return [];
		}
		const actual = pageValue(trace, pick.field);
		return [
			{
				field: pick.field,
				expected: value,
				actual,
				match: actual?.trim().toLowerCase() === value.trim().toLowerCase(),
			},
		];
	});
};

/** Flag a shared answer for review without changing the recorded choices. */
export const repeatedPicks = ({ picks }: Pick<TraceDraft, "picks">) => {
	const fields = new Map<string, string[]>();
	for (const p of picks) {
		if (p.kept && p.cut) {
			const value = p.cut.trim().toLowerCase();
			fields.set(value, [...(fields.get(value) ?? []), fieldLabel(p.field)]);
		}
	}
	return [...fields.values()].filter((names) => names.length > 1);
};
