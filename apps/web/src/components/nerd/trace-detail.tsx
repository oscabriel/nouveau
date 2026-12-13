import { api } from "@nouveau/backend/convex/_generated/api";
import { VOCABULARY_CHOICES } from "@nouveau/backend/convex/factVocabulary";
import {
	CHOICE_FIELDS,
	coffeePhrase,
	NOTE_QUESTION,
	producerQuestion,
	SENTENCE_QUESTION,
} from "@nouveau/backend/convex/pageQuestions";
import { Link } from "@tanstack/react-router";
import { useQuery } from "convex/react";

import { plural } from "@/lib/format";

import { fieldLabel, pageValue, repeatedPicks } from "./metrics";
import { Timing } from "./trace-row";
import type { Trace } from "./trace-row";

const pct = (p: number | undefined) =>
	p === undefined ? "–" : `${Math.round(p * 100)}%`;

const FactComparison = ({ trace }: { trace: Trace }) => {
	const address =
		trace.handle && trace.roasterSlug
			? { roaster: trace.roasterSlug, lot: trace.handle }
			: null;
	const current = useQuery(api.lots.get, address ?? "skip");
	const facts = current?.lot.id === trace.productId ? current.lot.facts : null;
	const rows = [
		"origin",
		"region",
		"producer",
		"variety",
		"process",
		"elevation",
		"roastLevel",
		"notes",
	] as const;
	const keptNotes = trace.notes
		.filter((n) => n.kept)
		.map((n) => n.note)
		.join(", ");
	return (
		<section>
			<div className="flex items-baseline justify-between gap-2">
				<h3 className="label-caps">Lot facts</h3>
				{address && (
					<Link
						className="text-xs underline underline-offset-4"
						params={address}
						to="/roaster/$roaster/$lot"
					>
						Open lot
					</Link>
				)}
			</div>
			<table className="mt-2 w-full table-fixed text-left text-xs leading-snug">
				<thead>
					<tr>
						{["Field", "Feed", "Page value", "On lot now"].map((label) => (
							<th
								key={label}
								className="text-muted-foreground border-b py-1.5 pr-1 font-normal first:w-[21%]"
							>
								{label}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{rows.map((field) => {
						const feed =
							field === "notes"
								? trace.feed?.notes
								: trace.feed?.attributes.find((a) => a.field === field)?.value;
						const page =
							field === "notes" ? keptNotes : pageValue(trace, field);
						const live =
							field === "notes" ? facts?.notes.join(", ") : facts?.[field];
						if (!feed && !page && !live) {
							return null;
						}
						return (
							<tr
								key={field}
								className="border-b align-top *:py-1.5 *:pr-1 *:wrap-anywhere"
							>
								<th className="text-muted-foreground font-normal capitalize">
									{fieldLabel(field)}
								</th>
								<td>{feed || "–"}</td>
								<td>{page || "–"}</td>
								<td className="font-medium">
									{live || (current === undefined && address ? "…" : "–")}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
			{repeatedPicks(trace).map((fields) => (
				<p
					key={fields.join(",")}
					className="border-foreground mt-3 border-l-2 pl-2 text-xs"
				>
					Check the source. Nouveau accepted the same value for{" "}
					{fields.join(" and ")}.
				</p>
			))}
			<p className="text-muted-foreground mt-2 text-xs leading-relaxed">
				The page column shows what passed validation on this read. Nouveau
				combines tasting notes and producer names across sources. The page can
				fill gaps or add process details. If roast levels disagree, the
				roaster&apos;s description can confirm the page value. The lot may also
				retain facts from earlier reads.{" "}
				{trace.feed ? "" : "This trace lacks a feed snapshot. "}
				{!facts && current !== undefined && "Current lot unavailable."}
			</p>
		</section>
	);
};

interface JudgmentProps {
	label: string;
	value: string;
	probability?: number;
	kept?: boolean;
	question?: string;
	runnerUp?: { option: string; probability: number };
	evidence?: string;
}

const Judgment = ({
	label,
	value,
	probability,
	kept,
	question,
	runnerUp,
	evidence,
}: JudgmentProps) => (
	<details className="group border-b text-xs">
		<summary className="hover:bg-muted grid cursor-pointer grid-cols-[0.7rem_4.5rem_minmax(0,1fr)_2.75rem_3rem] items-start gap-x-1.5 py-2 leading-snug sm:grid-cols-[0.7rem_5.5rem_minmax(0,1fr)_3rem_3.5rem]">
			<span aria-hidden className="text-muted-foreground group-open:hidden">
				+
			</span>
			<span
				aria-hidden
				className="text-muted-foreground hidden group-open:block"
			>
				−
			</span>
			<span className="text-muted-foreground capitalize">{label}</span>
			<span
				className={`wrap-anywhere ${kept === false ? "text-muted-foreground line-through" : ""}`}
			>
				{value}
			</span>
			<span className="tnum text-right">
				{pct(probability)}
				{probability !== undefined && (
					<span className="bg-foreground/10 mt-0.5 block h-0.5">
						<span
							className="bg-foreground block h-full"
							style={{ width: `${probability * 100}%` }}
						/>
					</span>
				)}
			</span>
			<span className="text-muted-foreground text-right">
				{kept !== undefined && (kept ? "Kept" : "Dropped")}
			</span>
		</summary>
		<div className="bg-muted space-y-2 p-3 leading-relaxed wrap-anywhere">
			{question && <p>{question}</p>}
			{evidence && (
				<p>
					<span className="text-muted-foreground">Source line </span>&quot;
					{evidence}&quot;
				</p>
			)}
			{runnerUp && (
				<p>
					<span className="text-muted-foreground">Runner-up </span>
					{runnerUp.option} · {pct(runnerUp.probability)}
				</p>
			)}
		</div>
	</details>
);

const Answers = ({ trace }: { trace: Trace }) => {
	const coffee = coffeePhrase(trace.name);
	const prompt = (template?: string) =>
		template?.replaceAll("%COFFEE%", coffee);
	const hasLines = trace.picks.length > 0 && trace.optionCount !== 1;
	return (
		<section className="space-y-5">
			<div>
				<h3 className="label-caps">Inside the request</h3>
				<p className="text-muted-foreground mt-1 text-xs leading-relaxed">
					Open a row for the current question wording and any recorded evidence.
					Percentages show Jev&apos;s confidence in a choice or a yes vote. A
					kept value passed Nouveau&apos;s rules and can still be wrong.
				</p>
			</div>
			{hasLines && (
				<div>
					<h4 className="label-caps border-b pb-2">
						Line choices{" "}
						{trace.optionCount !== undefined && (
							<span className="text-muted-foreground">
								· {trace.optionCount} options per field
							</span>
						)}
					</h4>
					{trace.picks.map((p) => (
						<Judgment
							key={p.field}
							label={fieldLabel(p.field)}
							probability={p.probability}
							kept={p.line === undefined ? undefined : p.kept}
							runnerUp={p.runnerUp}
							evidence={p.line}
							question={prompt(
								CHOICE_FIELDS.find(([field]) => field === p.field)?.[1]
							)}
							value={
								[p.cut, p.origin].filter(Boolean).join(", ") ||
								p.line ||
								(p.probability === undefined ? "No line recorded" : "None")
							}
						/>
					))}
				</div>
			)}
			{trace.producerCandidates && trace.producerCandidates.length > 0 && (
				<div>
					<h4 className="label-caps border-b pb-2">
						Producer names · yes or no
					</h4>
					<p className="text-muted-foreground border-b py-2 text-xs">
						Jev checks each name against its source excerpt. Nouveau keeps up to
						six distinct names with at least 50% yes probability. The single
						line choice is a fallback.
					</p>
					{trace.producerCandidates.map((p) => (
						<Judgment
							key={p.name}
							label="Producer"
							value={p.name}
							probability={p.probability}
							kept={p.kept}
							question={producerQuestion(trace.name, p.name, p.quote)}
							evidence={p.quote}
						/>
					))}
				</div>
			)}
			{trace.canonical.length > 0 && (
				<div>
					<h4 className="label-caps border-b pb-2">Classification</h4>
					<p className="text-muted-foreground border-b py-2 text-xs">
						Nouveau stores these categories separately from the roaster&apos;s
						wording.
					</p>
					{trace.canonical.map((c) => (
						<Judgment
							key={c.field}
							label={fieldLabel(c.field)}
							value={c.choice.replaceAll("_", " ")}
							probability={c.probability}
							runnerUp={c.runnerUp}
							question={prompt(
								VOCABULARY_CHOICES.find((v) => v.id === c.field)?.instructions
							)}
						/>
					))}
				</div>
			)}
			{trace.notes.length > 0 && (
				<div>
					<h4 className="label-caps border-b pb-2">
						Tasting notes · yes or no
					</h4>
					<p className="text-muted-foreground border-b py-2 text-xs">
						Current reads require a yes probability of at least 65%. Nouveau
						prefers whole flavor phrases and filters out texture alone.
					</p>
					{trace.notes.map((n, i) => (
						<Judgment
							key={i}
							label="Note"
							value={n.note}
							probability={n.probability}
							kept={n.kept}
							question={prompt(
								NOTE_QUESTION.instructions.replaceAll("%NOTE%", n.note)
							)}
						/>
					))}
				</div>
			)}
			{trace.sentences.length > 0 && (
				<div>
					<h4 className="label-caps border-b pb-2">
						Description sentences · yes or no
					</h4>
					{trace.sentences.map((s, i) => (
						<Judgment
							key={i}
							label="Sentence"
							value={s.sentence}
							probability={s.probability}
							kept={s.kept}
							question={prompt(SENTENCE_QUESTION.instructions)}
						/>
					))}
				</div>
			)}
		</section>
	);
};

export const TraceDetail = ({ trace }: { trace: Trace }) => (
	<div className="flex min-w-0 flex-col gap-5">
		<div>
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<h2 className="font-serif text-2xl leading-none">{trace.name}</h2>
				{trace.url && (
					<a
						href={trace.url}
						target="_blank"
						rel="noopener noreferrer"
						className="text-xs underline underline-offset-4"
					>
						Roaster page ↗
					</a>
				)}
			</div>
			<p className="text-muted-foreground my-2 text-xs leading-relaxed">
				{[
					trace.model,
					trace.stages.jev !== undefined &&
						trace.questionCount !== undefined &&
						`${plural(trace.questionCount, "question")} in one request`,
					trace.source === "plain"
						? "Direct fetch"
						: trace.source && "Firecrawl",
					trace.pageChars !== undefined &&
						`${trace.pageChars.toLocaleString()} page characters`,
					new Date(trace.startedAt).toLocaleString(),
					trace.deferrals && `${trace.deferrals} deferrals`,
				]
					.filter(Boolean)
					.join(" · ")}
			</p>
			<Timing trace={trace} />
			{trace.outcome !== "read" && (
				<p className="mt-2 text-xs">
					{trace.error ?? trace.outcome.replaceAll("_", " ")}
				</p>
			)}
		</div>
		<FactComparison trace={trace} />
		{trace.model && <Answers trace={trace} />}
		{trace.feed && (
			<p className="text-muted-foreground text-xs">
				Feed rule · {trace.feed.rule} ·{" "}
				{trace.feed.isLot ? "Coffee" : "Other product"}
			</p>
		)}
		{trace.gate && (
			<p className="text-xs">
				Prior coffee check · {trace.gate.jevChoice} ·{" "}
				{pct(trace.gate.coffeeProbability)} coffee probability ·{" "}
				{trace.gate.agreed ? "Agreed" : "Disagreed"} with feed
			</p>
		)}
	</div>
);
