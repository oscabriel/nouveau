import { Link } from "@tanstack/react-router";
import { useState } from "react";

import prior from "../../../../../eval/jev/before-precision.json";
import reference from "../../../../../eval/jev/reference.json";
import run from "../../../../../eval/jev/run.json";
import { evaluate, names, percent } from "../../../../../eval/jev/score";
import baseline from "../../../../../eval/jev/single-producer.json";

const report = evaluate(reference, run.items);
const shops = [...new Set(reference.map((r) => r.shop))];
const groups = report.closed.reduce((n, row) => n + row.hits, 0);

const Meter = ({
	value,
	muted = false,
}: {
	value: number | null;
	muted?: boolean;
}) => (
	<span className="tnum grid grid-cols-1 items-center justify-items-end gap-1 sm:grid-cols-[1fr_3.5rem] sm:gap-2">
		<span
			className="bg-foreground/10 order-last block h-1.5 w-full sm:order-first"
			aria-hidden
		>
			<span
				className={`block h-full ${muted ? "bg-foreground/50" : "bg-foreground"}`}
				style={{ width: `${100 * (value ?? 0)}%` }}
			/>
		</span>
		{percent(value)}
	</span>
);

interface Comparison {
	id: number;
	shop: string;
	title: string;
	expected: string;
	actual: string;
	correct: boolean;
}

const Examples = ({ checks }: { checks: Comparison[] }) => {
	const [all, setAll] = useState(false);
	const errors = checks.filter((row) => !row.correct);
	const visible = all || !errors.length ? checks : errors;
	return (
		<div className="bg-muted my-2 px-3 py-3 text-xs md:px-5">
			<div className="mb-3 flex flex-wrap items-center justify-between gap-2">
				<span>
					{errors.length} of {checks.length} items differ
				</span>
				{errors.length > 0 && (
					<button
						className="cursor-pointer underline underline-offset-4"
						onClick={() => setAll((v) => !v)}
						type="button"
					>
						{all ? "Show differences" : "Show all items"}
					</button>
				)}
			</div>
			<div className="max-h-80 overflow-auto">
				<table className="w-full table-fixed text-left leading-snug">
					<thead className="bg-muted sticky top-0">
						<tr>
							{["Item", "Reviewed label", "Nouveau"].map((h) => (
								<th className="border-b py-2 font-medium" key={h}>
									{h}
								</th>
							))}
						</tr>
					</thead>
					<tbody>
						{visible.map((c) => (
							<tr
								key={c.id}
								className="border-b align-top *:py-2 *:pr-2 *:wrap-anywhere"
							>
								<td>
									{c.title}
									<span className="text-muted-foreground block">{c.shop}</span>
								</td>
								<td>{c.expected || "None"}</td>
								<td>{c.actual || "None"}</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</div>
	);
};

const original = evaluate(reference, baseline.items);
const previous = evaluate(reference, prior.items);
const FieldComparison = ({ field }: { field: "producer" | "tastingNotes" }) => {
	const before = previous.open.find((row) => row.field === field);
	const after = report.open.find((row) => row.field === field);
	if (!before || !after) {
		return null;
	}
	const single = original.open.find((row) => row.field === "producer");
	const runs = [
		...(field === "producer" && single
			? [{ label: "One name", row: single }]
			: []),
		{ label: "Before", row: before },
		{ label: "Current", row: after },
	];
	return (
		<section className="mb-7 border-t pt-5">
			<h2 className="font-serif text-2xl">
				{field === "producer" ? "Producers" : "Tasting notes"}
			</h2>
			<p className="text-muted-foreground mt-1 text-sm">
				{after.hits + after.missing} reviewed{" "}
				{field === "producer" ? "names" : "notes"} across {report.coffees}{" "}
				coffees.{" "}
				{field === "producer"
					? "The first version picked a single name. Both later versions check multiple names. The current version includes a source excerpt for each name."
					: "Nouveau now checks full phrases in the description and removes duplicate words within accepted notes."}
			</p>
			<table className="tnum my-3 w-full text-right text-xs sm:text-sm">
				<thead className="text-muted-foreground">
					<tr className="*:py-2 *:font-normal">
						<th className="text-left">Run</th>
						<th>Matched</th>
						<th>Extra</th>
						<th>Precision</th>
						<th>Recall</th>
					</tr>
				</thead>
				<tbody>
					{runs.map(({ label, row }) => (
						<tr className="border-t *:py-2" key={label}>
							<th className="text-left font-normal">{label}</th>
							<td>{row.hits}</td>
							<td>{row.extra}</td>
							<td>{percent(row.precision)}</td>
							<td>{percent(row.recall)}</td>
						</tr>
					))}
				</tbody>
			</table>
			<details className="mb-4 text-xs">
				<summary className="cursor-pointer underline underline-offset-4">
					Compare results by coffee
				</summary>
				<div className="mt-3 max-h-72 overflow-auto">
					<table className="w-full table-fixed text-left leading-snug">
						<thead className="bg-background sticky top-0">
							<tr>
								{["Coffee", "Reviewed", "Before", "Current"].map((h) => (
									<th className="border-b py-2 pr-1 font-medium" key={h}>
										{h}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{after.checks.map((c, i) => (
								<tr
									key={c.id}
									className="border-b align-top *:py-2 *:pr-2 *:wrap-anywhere"
								>
									<td>
										{c.title}
										<span className="text-muted-foreground block">
											{c.shop}
										</span>
									</td>
									<td>{c.expected.join(" · ") || "None"}</td>
									<td>{before.checks[i].actual.join(" · ") || "None"}</td>
									<td>{c.actual.join(" · ") || "None"}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</details>
		</section>
	);
};

const Values = () => (
	<section>
		<h2 className="font-serif text-2xl">Extracted values</h2>
		<p className="text-muted-foreground mt-1 mb-5 max-w-prose text-sm">
			Precision counts how often an accepted value matches a label. Recall
			counts how many labeled values Nouveau finds. Select a field to inspect
			the comparisons.
		</p>
		<div className="label-caps grid grid-cols-[1.15fr_1fr_1fr] gap-4 border-b pb-2 text-xs sm:gap-8">
			<span>Field</span>
			<span className="text-right">Precision</span>
			<span className="text-right">Recall</span>
		</div>
		{report.open.map((row) => (
			<details key={row.field} className="group border-b">
				<summary className="hover:bg-muted grid cursor-pointer grid-cols-[1.15fr_1fr_1fr] items-center gap-x-4 gap-y-1 py-3 text-sm sm:gap-x-8">
					<span className="flex items-baseline gap-2">
						<span
							aria-hidden
							className="text-muted-foreground group-open:hidden"
						>
							+
						</span>
						<span
							aria-hidden
							className="text-muted-foreground hidden group-open:block"
						>
							−
						</span>
						{names[row.field]}
					</span>
					<Meter value={row.precision} />
					<Meter value={row.recall} muted />
					<span className="text-muted-foreground col-span-3 pl-4 text-xs">
						{row.hits} matched · {row.extra} extra · {row.missing} missing
					</span>
				</summary>
				{row.field === "producer" && (
					<p className="mb-2 text-xs">
						Nouveau returned multiple names on{" "}
						{row.checks.filter((c) => c.actual.length > 1).length} pages. Each
						person, farm or station counts separately.
					</p>
				)}
				<Examples
					checks={row.checks.map((c) => ({
						...c,
						expected: c.expected.join(" · "),
						actual: c.actual.join(" · "),
						correct: c.extra.length + c.missing.length === 0,
					}))}
				/>
			</details>
		))}
	</section>
);

const Categories = () => (
	<section>
		<h2 className="font-serif text-2xl">Category choices</h2>
		<p className="text-muted-foreground mt-1 mb-4 text-sm">
			{groups} of {report.coffees * report.closed.length} choices match. A
			correct &quot;not stated&quot; counts as a match.
		</p>
		{report.closed.map((row) => (
			<details className="group border-b" key={row.field}>
				<summary className="hover:bg-muted grid cursor-pointer grid-cols-[1.2fr_1fr] items-center gap-x-4 gap-y-1 py-3 text-sm">
					<span className="flex items-baseline gap-2">
						<span
							aria-hidden
							className="text-muted-foreground group-open:hidden"
						>
							+
						</span>
						<span
							aria-hidden
							className="text-muted-foreground hidden group-open:block"
						>
							−
						</span>
						{names[row.field]}
					</span>
					<Meter value={row.accuracy} />
					<span className="text-muted-foreground col-span-2 pl-4 text-xs">
						{row.hits} of {row.checks.length} correct · {row.correctAbsent}{" "}
						correct absences
					</span>
				</summary>
				<Examples checks={row.checks} />
			</details>
		))}
	</section>
);

export const Evaluation = () => (
	<main className="mx-auto max-w-6xl px-5 pt-6 pb-16 md:px-10">
		<Link
			className="text-muted-foreground text-xs underline underline-offset-4"
			to="/nerd-stuff"
			search={{}}
		>
			Back to Jev extraction
		</Link>
		<h1 className="mt-6 font-serif text-4xl leading-none">
			Extraction evaluation
		</h1>
		<p className="text-muted-foreground mt-3 max-w-prose text-sm">
			A saved test of Nouveau against {reference.length} reviewed shop items
			from {shops.length} roasters. We sent the {report.coffees} coffee pages to
			Jev once each and scored the answers after validation, before merging feed
			values.
		</p>
		<p className="tnum mt-3 mb-5 text-xs">
			{run.date} · {run.model} · {report.questions.toLocaleString()} questions ·{" "}
			{report.coffees} requests
		</p>
		<p className="text-muted-foreground mb-5 max-w-prose text-xs">
			We tuned the extractor on these pages. Each run uses the same labels and
			scoring rules. Results on other roasters may differ.
		</p>
		<FieldComparison field="tastingNotes" />
		<FieldComparison field="producer" />
		<div className="grid items-start gap-9 border-t pt-6 lg:grid-cols-[1.2fr_1fr] lg:gap-14">
			<Values />
			<div className="space-y-8">
				<Categories />
				<section>
					<h2 className="font-serif text-2xl">Feed classifier</h2>
					<details className="border-b text-sm">
						<summary className="cursor-pointer py-2">
							{report.gateHits} of {reference.length} items correct using feed
							rules alone
						</summary>
						<Examples
							checks={report.items.map((i) => ({
								...i,
								correct: i.coffee === i.prediction.classified,
								expected: i.coffee ? "Coffee" : "Other",
								actual: i.prediction.classified ? "Coffee" : "Other",
							}))}
						/>
					</details>
				</section>
			</div>
		</div>
		<details className="mt-8 max-w-prose text-sm leading-relaxed">
			<summary className="cursor-pointer underline underline-offset-4">
				How we scored the saved pages
			</summary>
			<div className="mt-3 space-y-3">
				<p>
					We reused September 2026 snapshots and reviewed labels from
					jev-think-test for {shops.join(", ")}. Five draft labels are excluded.
					These pages are separate from the live catalog.
				</p>
				<p>
					Reviewers could see tags and descriptions alongside page text. Jev saw
					only the title and saved page text. Missing information, wording
					differences and model mistakes can all lower the score.
				</p>
				<p>
					We match whole values once, ignoring capitalization, punctuation and
					accents. We split comma-separated regions and standardize meter units
					and ranges. We score only fields shared by both projects. This small
					sample does not establish accuracy across other roasters.
				</p>
			</div>
		</details>
	</main>
);
