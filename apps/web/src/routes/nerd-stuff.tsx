import { api } from "@nouveau/backend/convex/_generated/api";
import type { Id } from "@nouveau/backend/convex/_generated/dataModel";
import {
	createFileRoute,
	getRouteApi,
	lazyRouteComponent,
	Link,
} from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { Fragment, useEffect, useState } from "react";

import { Loader } from "@/components/loader";
import { LiveRow, statusWord } from "@/components/nerd/live-row";
import { showRecentReads } from "@/components/nerd/metrics";
import { RoasterPicker } from "@/components/nerd/roaster-picker";
import { FeedCheck, StatStrip } from "@/components/nerd/stat-strip";
import type { Run } from "@/components/nerd/stat-strip";
import { TraceDetail } from "@/components/nerd/trace-detail";
import { TraceRow } from "@/components/nerd/trace-row";
import type { Trace } from "@/components/nerd/trace-row";
import { useDocumentTitle } from "@/lib/use-document-title";

const Evaluation = lazyRouteComponent(
	() => import("@/components/nerd/evaluation"),
	"Evaluation"
);
const route = getRouteApi("/nerd-stuff");

/** Rows the live tail shows; the query caps it at 50 anyway. */
const TAIL_LIMIT = 30;

const TraceList = ({
	children,
	empty,
	inline,
	onSelect,
	selectedId,
	shopNames,
	title,
	traces,
}: {
	/** A row rendered ahead of the traces: the lot in flight. */
	children?: React.ReactNode;
	empty: string;
	inline: boolean;
	onSelect: (id: Trace["_id"]) => void;
	selectedId: Trace["_id"] | null;
	shopNames?: Map<string, string>;
	title: string;
	traces: Trace[] | undefined;
}) => (
	<section>
		<h2 className="label-caps flex items-baseline gap-2 border-b pb-2">
			{title}
			{traces !== undefined && (
				<span className="tnum text-muted-foreground">{traces.length}</span>
			)}
		</h2>
		{traces && traces.length > 0 && <FeedCheck traces={traces} />}
		{traces === undefined ? (
			<div className="py-8">
				<Loader />
			</div>
		) : (
			<ul>
				{children}
				{traces.length === 0 && children === undefined && (
					<li className="text-muted-foreground py-3 text-xs leading-snug">
						{empty}
					</li>
				)}
				{traces.map((trace) => (
					<Fragment key={trace._id}>
						<TraceRow
							shopName={
								trace.roasterSlug
									? shopNames?.get(trace.roasterSlug)
									: undefined
							}
							onSelect={() => {
								onSelect(trace._id);
							}}
							selected={trace._id === selectedId}
							trace={trace}
						/>
						{inline && trace._id === selectedId && (
							<li className="border-b py-4">
								<TraceDetail trace={trace} />
							</li>
						)}
					</Fragment>
				))}
			</ul>
		)}
	</section>
);

/** The run the URL names, else the newest; undefined while loading. */
const useRun = (runParam: Id<"pipelineRuns"> | undefined) => {
	const picked = useQuery(
		api.nerdStuff.run,
		runParam === undefined ? "skip" : { runId: runParam }
	);
	const latest = useQuery(
		api.nerdStuff.latestRun,
		runParam === undefined ? {} : "skip"
	);
	return runParam === undefined ? latest : picked;
};

/**
 * The run's traces and the tail less those same rows, so a lot appears
 * once. The tail waits for the run and its rows, so a run's rows never
 * show up in the tail and then jump out of it.
 */
const useTraces = (
	run: Run | null | undefined,
	recent: Trace[] | undefined
) => {
	const hasRun = run !== undefined && run !== null;
	const runTraces = useQuery(
		api.nerdStuff.traces,
		hasRun ? { runId: run._id } : "skip"
	);
	if (run === undefined || (hasRun && runTraces === undefined)) {
		return { runTraces, tail: undefined };
	}
	const runIds = new Set(runTraces?.map((trace) => trace._id));
	const tail = recent?.filter((trace) => !runIds.has(trace._id));
	return { runTraces, tail };
};

const useWide = () => {
	const [wide, setWide] = useState(
		() => window.matchMedia("(min-width: 64rem)").matches
	);
	useEffect(() => {
		const mq = window.matchMedia("(min-width: 64rem)");
		const update = () => setWide(mq.matches);
		mq.addEventListener("change", update);
		return () => mq.removeEventListener("change", update);
	}, []);
	return wide;
};

const selectTrace = ({
	runTraces,
	tail,
	selectedId,
	wide,
	running,
}: {
	runTraces?: Trace[];
	tail?: Trace[];
	selectedId: Trace["_id"] | null;
	wide: boolean;
	running: boolean;
}) => {
	const fallback = running
		? runTraces?.at(-1)
		: (runTraces?.find((t) => t.picks.some((p) => p.kept)) ??
			runTraces?.[0] ??
			tail?.[0]);
	return (
		runTraces?.find((t) => t._id === selectedId) ??
		tail?.find((t) => t._id === selectedId) ??
		(wide ? fallback : null)
	);
};
const RunSummary = ({
	run,
	requested,
	rows,
	name,
	pinned,
}: {
	run: Run | null | undefined;
	requested: Run | null | undefined;
	rows: Trace[] | undefined;
	name?: string;
	pinned: boolean;
}) => (
	<>
		<div className="mt-6 mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs">
			<h2 className="label-caps">
				{run
					? [name, statusWord(run)].filter(Boolean).join(" · ")
					: "Recent reads"}
			</h2>
			{!run && requested && (
				<Link
					className="underline underline-offset-4"
					to="/nerd-stuff"
					search={{ run: requested._id }}
				>
					View last manual run
				</Link>
			)}
			{pinned && (
				<Link
					className="underline underline-offset-4"
					to="/nerd-stuff"
					search={{}}
				>
					Latest reads
				</Link>
			)}
			{run && (
				<span className="text-muted-foreground">
					{new Date(run.createdAt).toLocaleString()} · {run.deferred} deferred ·{" "}
					{run.failed} failed
				</span>
			)}
		</div>
		{rows && <StatStrip traces={rows} run={run ?? null} />}
		{rows && rows.length > 0 && (
			<p className="text-muted-foreground mt-2 text-xs leading-relaxed">
				{run
					? "Run time includes waits between lots."
					: `Showing the latest ${rows.length} reads across all roasters.`}{" "}
				Jev times include the network round trip. Each bar spans one read.
			</p>
		)}
	</>
);

const Workbench = () => {
	const { run: runParam } = route.useSearch();
	const navigate = route.useNavigate();
	const requested = useRun(runParam);
	const recent = useQuery(api.nerdStuff.recentTraces, { limit: TAIL_LIMIT });
	const run =
		requested &&
		showRecentReads(requested, recent?.[0]?.startedAt, runParam !== undefined)
			? null
			: requested;
	const { runTraces, tail } = useTraces(
		recent === undefined && !runParam ? undefined : run,
		recent
	);
	const roasters = useQuery(api.roasters.listActive);
	const [selectedId, setSelectedId] = useState<Trace["_id"] | null>(null);
	const wide = useWide();
	const rows = run ? runTraces : tail;
	const running = run?.status === "running";
	const selected = selectTrace({ runTraces, tail, selectedId, wide, running });
	const toggle = (id: Trace["_id"]) =>
		setSelectedId((prev) => (prev === id ? null : id));
	const name = roasters?.find((r) => r.id === run?.roasterId)?.name;
	const selection = {
		onSelect: toggle,
		selectedId: selected?._id ?? null,
		inline: !wide,
	};

	return (
		<main className="px-5 pt-6 md:px-10 md:pt-8">
			<div className="flex flex-wrap items-end justify-between gap-5">
				<div>
					<h1 className="font-serif text-4xl leading-none font-normal">
						Jev extraction
					</h1>
					<p className="text-muted-foreground mt-2 max-w-xl text-sm leading-snug">
						One request per coffee. Jev picks lines from the roaster&apos;s
						page, classifies the coffee and checks tasting notes. Nouveau
						validates the answers and combines them with the feed.{" "}
						<Link
							className="text-foreground underline underline-offset-4"
							to="/nerd-stuff"
							search={{ view: "evaluation" }}
						>
							View benchmark
						</Link>
					</p>
				</div>
				<div className="max-w-full min-w-0">
					<RoasterPicker
						onStarted={(id) => {
							setSelectedId(null);
							void navigate({ search: { run: id } });
						}}
						run={run ?? null}
					/>
				</div>
			</div>
			<RunSummary
				run={run}
				requested={requested}
				rows={rows}
				name={name}
				pinned={Boolean(runParam)}
			/>
			<div className="mt-5 grid items-start gap-10 lg:grid-cols-[minmax(0,4fr)_minmax(0,5fr)]">
				<div className="flex min-w-0 flex-col gap-7">
					{run && (
						<TraceList
							{...selection}
							title="This run"
							traces={runTraces}
							empty="No completed reads for this run."
						>
							{running ? <LiveRow run={run} /> : undefined}
						</TraceList>
					)}
					<TraceList
						{...selection}
						shopNames={new Map(roasters?.map((shop) => [shop.slug, shop.name]))}
						title={run ? "Other recent reads" : "Page reads"}
						traces={tail}
						empty="No other recorded reads."
					/>
				</div>
				{wide && selected && (
					<aside
						className="sticky top-5 max-h-[calc(100vh-2.5rem)] overflow-y-auto pr-3"
						key={selected._id}
					>
						<TraceDetail trace={selected} />
					</aside>
				)}
			</div>
		</main>
	);
};

interface LotAddress {
	roaster: string;
	lot: string;
}

const LotTrace = ({ address }: { address: LotAddress }) => {
	const trace = useQuery(api.nerdStuff.lotTrace, address);
	return (
		<main className="mx-auto max-w-3xl px-5 py-8 md:px-10">
			<nav className="text-muted-foreground mb-8 flex justify-between text-sm underline underline-offset-4">
				<Link params={address} to="/roaster/$roaster/$lot">
					Back to lot
				</Link>
				<Link to="/nerd-stuff" search={{ view: "evaluation" }}>
					View benchmark
				</Link>
				<Link to="/nerd-stuff" search={{}}>
					Jev extraction
				</Link>
			</nav>
			<h1 className="mb-6 font-serif text-3xl">Jev extraction trace</h1>
			{trace === undefined && <Loader />}
			{trace === null && <p>No extraction trace is available for this lot.</p>}
			{trace && <TraceDetail trace={trace} />}
		</main>
	);
};

const Pipeline = () => {
	const { roaster, lot, view } = route.useSearch();
	useDocumentTitle(
		view === "evaluation" ? "Extraction evaluation" : "Jev extraction"
	);
	if (view === "evaluation") {
		return <Evaluation />;
	}
	return roaster && lot ? (
		<LotTrace address={{ roaster, lot }} />
	) : (
		<Workbench />
	);
};

export const Route = createFileRoute("/nerd-stuff")({
	component: Pipeline,
	head: () => ({ meta: [{ title: "Jev extraction | Nouveau" }] }),
	validateSearch: (search: Record<string, unknown>) => {
		if (search.view === "evaluation") {
			return { view: "evaluation" as const };
		}
		if (
			typeof search.roaster === "string" &&
			typeof search.lot === "string" &&
			search.roaster &&
			search.lot
		) {
			return { roaster: search.roaster, lot: search.lot };
		}
		return typeof search.run === "string" && search.run !== ""
			? { run: search.run as Id<"pipelineRuns"> }
			: {};
	},
});
