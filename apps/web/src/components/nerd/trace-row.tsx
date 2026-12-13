import type { api } from "@nouveau/backend/convex/_generated/api";
import { Link } from "@tanstack/react-router";
import type { FunctionReturnType } from "convex/server";
import { ArrowUpRight } from "lucide-react";

import { formatMs, plural } from "@/lib/format";

import { durations } from "./metrics";

export type Trace = FunctionReturnType<
	typeof api.nerdStuff.recentTraces
>[number];

const OUTCOME_WORD: Record<Trace["outcome"], string> = {
	deferred: "Deferred",
	failed: "Failed",
	no_key: "No key",
	read: "Read",
};

const timing = (ms: number | undefined) =>
	ms === undefined ? "–" : formatMs(ms);

export const Timing = ({ trace }: { trace: Trace }) => {
	const time = durations(trace);
	const { page, jev } = trace.stages;
	if (!time) {
		return (
			<span className="tnum text-xs">
				Page {timing(page)} · Jev {timing(jev)} · Total unavailable
			</span>
		);
	}
	const { elapsed, other } = time;
	return (
		<span className="tnum block text-xs">
			<span className="mb-1.5 flex h-1.5 w-full overflow-hidden" aria-hidden>
				{elapsed > 0 && (
					<>
						<span
							className="bg-foreground/35"
							style={{ width: `${(100 * (page ?? 0)) / elapsed}%` }}
						/>
						<span
							className="bg-foreground"
							style={{ width: `${(100 * (jev ?? 0)) / elapsed}%` }}
						/>
						<span
							className="bg-foreground/10"
							style={{ width: `${(100 * other) / elapsed}%` }}
						/>
					</>
				)}
			</span>
			<span className="text-muted-foreground flex flex-wrap gap-x-3 gap-y-1">
				<span>Page {timing(page)}</span>
				<span className="text-foreground font-medium">Jev {timing(jev)}</span>
				<span>Other {formatMs(other)}</span>
				<span className="ml-auto">{formatMs(elapsed)} total</span>
			</span>
		</span>
	);
};

export const TraceRow = ({
	onSelect,
	selected,
	shopName,
	trace,
}: {
	onSelect: () => void;
	selected: boolean;
	shopName?: string;
	trace: Trace;
}) => {
	const kept = trace.picks
		.filter((p) => p.kept)
		.flatMap((p) => [p.cut, p.origin].filter(Boolean));
	const notes = trace.notes.filter((n) => n.kept).map((n) => n.note);
	const producers =
		trace.producerCandidates?.filter((p) => p.kept).map((p) => p.name) ?? [];
	const summary = [...new Set([...producers, ...kept, ...notes])].join(" · ");
	return (
		<li
			className={`hover:bg-muted focus-within:bg-muted border-b ${selected ? "bg-muted border-l-foreground border-l-2" : ""}`}
		>
			<div className="flex items-start">
				<button
					aria-pressed={selected}
					className="min-w-0 flex-1 cursor-pointer px-3 py-3 text-left"
					onClick={onSelect}
					type="button"
				>
					{shopName && (
						<span className="text-muted-foreground block text-xs">
							{shopName}
						</span>
					)}
					<span className="mb-1 flex flex-wrap items-baseline justify-between gap-x-2">
						<span className="text-sm font-medium">
							{trace.name || "Unknown lot"}
						</span>
						<span className="text-muted-foreground tnum text-xs">
							{trace.outcome === "read"
								? plural(trace.questionCount ?? 0, "question")
								: OUTCOME_WORD[trace.outcome]}
						</span>
					</span>
					<span className="text-muted-foreground mb-3 block truncate text-xs">
						{trace.error ?? (summary || "No page fields or notes kept")}
					</span>
					<Timing trace={trace} />
				</button>
				{trace.handle !== null && trace.roasterSlug !== null && (
					<Link
						aria-label={`Open ${trace.name}`}
						className="text-muted-foreground hover:text-foreground p-3 pl-0"
						params={{ lot: trace.handle, roaster: trace.roasterSlug }}
						to="/roaster/$roaster/$lot"
					>
						<ArrowUpRight aria-hidden className="size-4" />
					</Link>
				)}
			</div>
		</li>
	);
};
