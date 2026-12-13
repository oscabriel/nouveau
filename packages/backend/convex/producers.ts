// Only propose names actually present in the title or in Jev's page head.
// A page may name a grower, the farm and the station in different paragraphs.
import { findCountries, findProcesses } from "./extraction";
import { jevNoul } from "./jev";
import { splitProducerNames, verifyProducer } from "./lotFacts";

export interface ProducerCandidate {
	name: string;
	quote: string;
}

const MAX_CANDIDATES = 18;
const MAX_PRODUCERS = 6;
const MIN_YES = 0.5;
const WORD = String.raw`[\p{Lu}][\p{L}\p{M}'’-]*`;
const NAME = String.raw`${WORD}(?:[ \t]+(?:(?:de|del|la|los|las|of)[ \t]+)?${WORD}){0,4}`;
const FACILITY = new RegExp(
	String.raw`(?<!\p{L})(?:Finca|Hacienda|Rancho|Fazenda|Granja|Sitio|Sítio|Cooperativa)[ \t]+${NAME}|${NAME}[ \t]+(?:[Ee]state|[Ff]arms?|[Ff]actory|[Ff]amily|[Ww]ashing [Ss]tation|[Ww]et [Mm]ill|[Cc]ooperative(?: [Ss]ociety)?|[Cc]o-?[Oo]p|[Cc]offee [Pp]roject)(?!\p{L})`,
	"gu"
);
const ROLE = new RegExp(
	String.raw`(?:\b(?:[Pp]roduced|[Gg]rown|[Ff]armed|[Mm]anaged|[Oo]wned|[Oo]perated) by|[Pp]roducers?|[Ff]armers?|[Gg]rowers?|[Oo]wner|[Ff]arm,)[ \t]+(?<name>${NAME})`,
	"gu"
);
const SUBJECT = new RegExp(
	String.raw`(?<name>${NAME})(?:, a (?:washing station|farm|cooperative)|[ \t]+(?:grows|produces|owns|runs|manages|operates|began operating|is a .{0,26}producer)\b)`,
	"gu"
);
const CAPITALIZED = new RegExp(
	String.raw`(?<![\p{L}'’-])${WORD}(?:[ \t]+${WORD}){1,3}`,
	"gu"
);
const LABEL =
	/^(?:producers?|farm(?:ers?)?|growers?|estate|washing station|cooperative|co-op|owner(?:\s*\/\s*producer)?)(?:\s*[:|–-]\s*(?<value>.+))?$/iu;
const SKIP =
	/^(?:abstract|origin|region|producer|farm|estate|washing station|notes|tasting notes|about|description|details|process|variety|altitude|elevation|organic|coffee|smallholders?|single origin|blend|seasonal blend|espresso|filter|(?:red|white|yellow|black) honey)$/iu;
const NOISE =
	/\b(?:roast|roasted|price|subscription|shop|shipping|delivery|coffee beans|selection|harvest|grind|farm gate|single origin series|separation|cart|brew|chocolate|flavor|notes|bag|variety|gesha|geisha|bourbon|instant|decaf)\b/iu;
const PROSE =
	/\b(?:farm|station|producer|producers|estate|harvest|owned|family|managed|processing|grower|cooperative|cultivated|mill|grows|founding|returned|agronomy)\b/iu;
const NAME_SPLIT = /\s*(?:[,;|/]|\s[-–—]\s|\s[Aa]nd\s)\s*/u;

export const producerKey = (value: string) =>
	value.normalize("NFKD").replaceAll(/\p{M}/gu, "").toLowerCase().trim();

export const producerCandidates = (
	title: string,
	text: string
): ProducerCandidate[] => {
	const found = new Map<string, ProducerCandidate>();
	const add = (raw: string, source: string) => {
		const name = verifyProducer(
			raw
				.trim()
				.replace(/^(?:and|at)\s+/iu, "")
				.replace(/['’]s$/u, "")
		);
		if (
			!name ||
			found.size >= MAX_CANDIDATES ||
			!source.includes(name) ||
			SKIP.test(name) ||
			NOISE.test(name) ||
			findCountries(name).length ||
			findProcesses(name).length
		) {
			return;
		}
		if (
			/\scoffee$|^(?:about|this|our)\s|['’]s (?:farm|family|estate|washing station|mill)$|^cooperative society$/iu.test(
				name
			)
		) {
			return;
		}
		if (
			name.includes(" of ") &&
			name.split(" of ").every((part) => part.includes(" "))
		) {
			return;
		}
		const key = producerKey(name);
		if (found.has(key)) {
			return;
		}
		const index = source.indexOf(name);
		found.set(key, {
			name,
			quote: source
				.slice(Math.max(0, index - 55), index + name.length + 55)
				.trim(),
		});
	};
	const lines = text
		.split("\n")
		.map((l) => l.trim())
		.filter(Boolean);
	for (const [i, line] of lines.entries()) {
		const label = LABEL.exec(line);
		const value = label?.groups?.value ?? lines[i + 1];
		if (label && value && value.length < 160) {
			for (const part of splitProducerNames(value)) {
				add(part, label.groups?.value ? line : `${line}\n${value}`);
			}
		}
	}
	for (const part of title.replace(/^\d{4}\s+/u, "").split(NAME_SPLIT)) {
		add(part, title);
	}
	for (const re of [FACILITY, ROLE, SUBJECT]) {
		for (const m of text.matchAll(re)) {
			add(
				m.groups?.name ?? m[0],
				text.slice(Math.max(0, m.index - 60), m.index + m[0].length + 60)
			);
		}
	}
	for (const sentence of text.split(/\n|(?<=[.!?])\s+/u)) {
		if (
			!PROSE.test(sentence) &&
			!/\b(?:grown|produced|farmed) by .+? (?:and|&) /iu.test(sentence)
		) {
			continue;
		}
		for (const m of sentence.matchAll(CAPITALIZED)) {
			add(
				m[0].replace(
					/^(?:Producers?|Farmers?|Owner|From|The|At|In|About|Meet)\s+/u,
					""
				),
				sentence
			);
		}
	}
	return [...found.values()];
};

export const producerVerdicts = (
	candidates: ProducerCandidate[],
	answers: Record<string, unknown>
) => {
	const judged = candidates.flatMap((candidate, i) => {
		const probability = jevNoul(answers[`producer_${i}`]);
		if (probability === null || !(probability >= 0 && probability <= 1)) {
			return [];
		}
		return [{ ...candidate, probability, kept: false }];
	});
	const passing = judged.filter((p) => p.probability >= MIN_YES);
	// Prefer a full proper name, but "estate" in "the Kambarare estate"
	// describes the property when the name itself also passed.
	const named = passing.filter(
		(p) =>
			!passing.some(
				(other) =>
					other !== p &&
					p.name.replace(/ (?:estate|farm|factory|washing station)$/u, "") ===
						other.name
			)
	);
	const distinct = named.filter(
		(p) =>
			!named.some(
				(other) =>
					other !== p &&
					` ${producerKey(other.name)} `.includes(` ${producerKey(p.name)} `)
			)
	);
	// oxlint-disable-next-line unicorn/no-array-sort -- Convex targets ES2021. This is a fresh array.
	distinct.sort((a, b) => b.probability - a.probability);
	for (const p of distinct.slice(0, MAX_PRODUCERS)) {
		p.kept = true;
	}
	return judged;
};
