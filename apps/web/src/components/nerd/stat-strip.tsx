import type { api } from "@nouveau/backend/convex/_generated/api";
import type { FunctionReturnType } from "convex/server";

import { formatMs, plural } from "@/lib/format";

import { compareFeed, fieldLabel, readingStats } from "./metrics";
import type { Trace } from "./trace-row";

export type Run = NonNullable<FunctionReturnType<typeof api.nerdStuff.run>>;

const Stat = ({ label, value }: { label: string; value: string }) => (
	<div className="flex flex-col gap-1 border-l px-3 first:border-0 md:px-5">
		<dt className="label-caps text-muted-foreground text-[10px]">{label}</dt>
		<dd className="tnum text-lg leading-tight md:text-2xl">{value}</dd>
	</div>
);

export const StatStrip = ({
	traces,
	run,
}: {
	traces: Trace[];
	run: Run | null;
}) => {
	const stats = readingStats(traces);
	const settled = run && run.status !== "running" && run.status !== "queued";
	return (
		<dl className="grid grid-cols-3 gap-y-4 border-y py-4 md:grid-cols-6">
			<Stat label="Questions" value={stats.questions.toLocaleString()} />
			<Stat label="Requests" value={String(stats.requests)} />
			<Stat
				label="Jev median"
				value={stats.median === null ? "–" : formatMs(stats.median)}
			/>
			<Stat
				label="Jev total"
				value={stats.requests ? formatMs(stats.jev) : "–"}
			/>
			<Stat
				label="Page total"
				value={
					traces.some((t) => t.stages.page !== undefined)
						? formatMs(stats.page)
						: "–"
				}
			/>
			<Stat
				label={settled ? "Run elapsed" : "Finished reads"}
				value={
					settled
						? formatMs(run.updatedAt - run.createdAt)
						: String(traces.length)
				}
			/>
		</dl>
	);
};

export const FeedCheck = ({ traces }: { traces: Trace[] }) => {
	const checks = traces.flatMap((t) =>
		compareFeed(t).map((c) => ({ ...c, name: t.name, id: t._id }))
	);
	const matches = checks.filter((c) => c.match).length;
	const count = new Set(checks.map((c) => c.id)).size;
	return (
		<details className="border-b py-3 text-xs">
			<summary className="cursor-pointer">
				<span className="label-caps mr-3">Feed agreement</span>
				{checks.length
					? `${matches} of ${checks.length} fields match across ${plural(count, "read")}`
					: "No comparable fields"}
			</summary>
			<p className="text-muted-foreground my-3 max-w-prose leading-relaxed">
				For each field with a feed value and a line question, we compare the
				accepted page value with the feed, ignoring case and outer spaces. We
				count missing values as misses and exclude fields with no feed
				reference. Wording can differ and both sources can be wrong. This check
				cannot measure overall accuracy.
			</p>
			{checks.length > 0 && (
				<div className="max-h-72 overflow-auto">
					<table className="w-full table-fixed text-left">
						<thead className="bg-background sticky top-0">
							<tr>
								{["Lot", "Field", "Feed", "Accepted", "Match"].map((h) => (
									<th key={h} className="label-caps border-b py-2 text-[10px]">
										{h}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{checks.map((c) => (
								<tr
									key={c.id + c.field}
									className="border-b align-top **:py-2 **:pr-1 **:wrap-anywhere"
								>
									<td>{c.name}</td>
									<td>{fieldLabel(c.field)}</td>
									<td>{c.expected}</td>
									<td>{c.actual ?? "–"}</td>
									<td>{c.match ? "Yes" : "No"}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</details>
	);
};
