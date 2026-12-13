// Shared by the request builder and the trace inspector. Historical traces
// record choices and evidence, so the inspector labels these as current wording.
import type { JevQuestion } from "./jev";
import type { PageFacts } from "./lotFacts";

/** A fact field Jev locates with one Choice over the page's lines. */
export type ChoiceField = Exclude<
	keyof PageFacts,
	"tastingNotes" | "producers" | "origin"
>;

/** The Choice question for one fact field, over the page's lines. */
export const CHOICE_FIELDS: readonly (readonly [ChoiceField, string])[] = [
	[
		"elevation",
		"Which of these states the elevation or altitude at which %COFFEE% was grown?",
	],
	["process", "Which of these terms names the process used for %COFFEE%?"],
	[
		"producer",
		"Which of these names the producer, farm, or washing station of %COFFEE%?",
	],
	[
		"region",
		"Which of these names the growing region of %COFFEE%? A country alone is not a region.",
	],
	["roastLevel", "Which of these states the roast level of %COFFEE%?"],
	["variety", "Which of these names the variety or varieties of %COFFEE%?"],
];

/**
 * One Noul per note candidate (ADR-0010, amended 2026-09-21), the note
 * spelled out. The unit Jev judges is the note, not the line: a line that
 * mixes a real note with a roast word no longer gets one verdict for both.
 * Sweet Bloom's featured-products block once passed the note question with
 * another blend's notes; the coffee is named, and another coffee the shop
 * sells is spelled out as a wrong answer.
 */
export const NOTE_QUESTION: JevQuestion = {
	instructions:
		'Is "%NOTE%" one of the flavor or aroma notes the roaster attributes to %COFFEE%, rather than a note of another coffee the shop sells, a roast level, a certification, a process, or brewing guidance?',
	type: "noul",
};

export const SENTENCE_QUESTION: JevQuestion = {
	instructions:
		"Does this sentence describe %COFFEE% (its flavor, aroma, character, or growing details) rather than the roaster, the shop, shipping, brewing advice, or other products?",
	type: "noul",
};

export const producerQuestion = (
	name: string,
	candidate: string,
	quote: string
): string =>
	`Does the page explicitly identify "${candidate}" as a grower, producer, farm, estate, cooperative, mill or washing station for ${coffeePhrase(name)}? Include a named farmer and their farm separately. Reject regions, product names alone, unrelated people, and producers of other coffees. Check this excerpt in context: ${JSON.stringify(quote)}`;

/** How every question refers to the lot: by name when the read knows it. */
export const coffeePhrase = (name: string): string =>
	name === ""
		? "the one coffee sold on this product page"
		: `"${name}", the one coffee sold on this product page`;
