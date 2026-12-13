import { describe, expect, test } from "vitest";

import {
	canonicalOf,
	factPassage,
	hasMissingPageFacts,
	isThin,
	joinNotes,
	MAX_PAGE_READS,
	mergedFacts,
	needsPageFacts,
	notesList,
	PAGE_FACTS_RETRY_MS,
	splitNotes,
	variantGrind,
	verifyElevation,
	verifyNote,
	verifyNotes,
	verifyProducer,
	verifyRegion,
	verifyVariety,
} from "./lotFacts";

test("size-only labels are never grinds and sizes can precede or follow an option", () => {
	for (const label of [
		"4oz",
		"12 oz.",
		"1 lb.",
		"2 lbs",
		"10.5oz",
		"Default Title",
	]) {
		expect(variantGrind(label)).toBeNull();
	}
	expect(variantGrind("1.5 lb (24 oz) / Whole Bean")).toBe("Whole Bean");
	expect(variantGrind("Drip - Whole Bean / 1 KILO")).toBe("Drip - Whole Bean");
	expect(variantGrind("2kg / Grind for Espresso")).toBe("Grind for Espresso");
	expect(variantGrind("Whole Bean")).toBe("Whole Bean");
});

describe("notes", () => {
	test("a descriptor clause becomes a list, whatever the roaster's separator", () => {
		// Fixtures from the 2026-09-15 audit (D3, D4, D5).
		expect(splitNotes("peach, melon, and red tea")).toEqual([
			"peach",
			"melon",
			"red tea",
		]);
		expect(
			splitNotes("Cherry Cola - Dried Fig - Brown Sugar - Cocoa Nib")
		).toEqual(["Cherry Cola", "Dried Fig", "Brown Sugar", "Cocoa Nib"]);
		expect(splitNotes("Prunes • Fig Danish • Nutmeg")).toEqual([
			"Prunes",
			"Fig Danish",
			"Nutmeg",
		]);
		expect(splitNotes("Caramel + Stone Fruit")).toEqual([
			"Caramel",
			"Stone Fruit",
		]);
		// Coava writes the Oxford ampersand: ", &" is one separator.
		expect(splitNotes("red plum, brown sugar, & black tea.")).toEqual([
			"red plum",
			"brown sugar",
			"black tea",
		]);
		expect(splitNotes("bittersweet chocolate and graham cracker")).toEqual([
			"bittersweet chocolate",
			"graham cracker",
		]);
	});

	test("a swallowed clause drops out instead of becoming a note", () => {
		// Passenger "Necessary Dark Roast" as the old regex stored it.
		expect(
			splitNotes(
				"bittersweet chocolate and graham cracker, this classic Dark Roast tastes great on its own or with the addition"
			)
		).toEqual(["bittersweet chocolate", "graham cracker"]);
		expect(verifyNote("this classic Dark Roast tastes great")).toBeNull();
	});

	test("lead-ins, articles and trailing punctuation are not part of a note", () => {
		expect(verifyNote("Notes of Cherry")).toBe("Cherry");
		expect(verifyNote("a molasses-like sweetness")).toBe(
			"molasses-like sweetness"
		);
		expect(verifyNote("stewed blueberries.")).toBe("stewed blueberries");
		expect(verifyNote("")).toBeNull();
		expect(verifyNote("🌑")).toBeNull();
	});

	test("lists dedupe case-insensitively and cap at eight", () => {
		expect(verifyNotes(["Cherry", "cherry", "Cocoa"])).toEqual([
			"Cherry",
			"Cocoa",
		]);
		expect(splitNotes("a, b, c, d, e, f, g, h, i, j").length).toBe(8);
	});

	test("reads treat an unset list as empty", () => {
		expect(notesList()).toEqual([]);
		expect(notesList(["peach"])).toEqual(["peach"]);
		expect(joinNotes(["peach", "melon"])).toBe("peach, melon");
		expect(joinNotes()).toBeNull();
		expect(joinNotes([])).toBeNull();
	});
});

describe("field shapes", () => {
	test("elevation is a number with a unit", () => {
		// Determinism runs, audit §4.
		expect(verifyElevation("1800 MASL")).toBe("1800 MASL");
		expect(verifyElevation("1,600 - 1,800 masl")).toBe("1,600 - 1,800 masl");
		expect(verifyElevation("1500-1730masl")).toBe("1500-1730masl");
		expect(verifyElevation("1600 - 1700 m")).toBe("1600 - 1700 m");
		expect(verifyElevation("1900-2200m")).toBe("1900-2200m");
		expect(verifyElevation("Not specified")).toBeNull();
		expect(verifyElevation("high")).toBeNull();
		expect(verifyElevation("2100")).toBeNull();
	});

	test("variety is a short name or list, not a sentence", () => {
		expect(verifyVariety("Heirloom")).toBe("Heirloom");
		expect(verifyVariety("SL28, SL34, Ruiru 11")).toBe("SL28, SL34, Ruiru 11");
		expect(verifyVariety("74110 & 74158")).toBe("74110 & 74158");
		expect(
			verifyVariety("A mix of local landrace varieties grown by the family")
		).toBeNull();
		expect(verifyVariety("Not specified.")).toBeNull();
		expect(verifyVariety("Blend")).toBeNull();
	});

	test("region is place-shaped and a few words long", () => {
		expect(verifyRegion("Chinacla, La Paz")).toBe("Chinacla, La Paz");
		expect(verifyRegion("Gedeb")).toBe("Gedeb");
		expect(verifyRegion("the highlands north of the capital city")).toBeNull();
		expect(verifyRegion("1800m")).toBeNull();
	});

	test("producer is a name, not prose", () => {
		expect(verifyProducer("Wilfredo Ule Vargas")).toBe("Wilfredo Ule Vargas");
		expect(verifyProducer("Iyenga FCS")).toBe("Iyenga FCS");
		// A blend's page says who grew it in a word that names no one.
		expect(verifyProducer("varied")).toBeNull();
		expect(verifyProducer("Various Producers")).toBeNull();
		// Sey, both determinism runs.
		expect(
			verifyProducer(
				"a blend of harvests from a small group of producers in San Agustín, Huila"
			)
		).toBeNull();
		expect(
			verifyProducer("A small group of producers in San Agustín, Huila")
		).toBeNull();
		expect(verifyProducer("Grown by Hazel Arias.")).toBe(
			"Grown by Hazel Arias"
		);
	});
});

describe("merge", () => {
	const page = {
		elevation: "1800 MASL",
		process: "Natural",
		tastingNotes: ["Blackberry", "Cocoa"],
		variety: "SL28",
	};

	test("conflicting process values keep the feed, missing values use the page", () => {
		expect(
			mergedFacts({ origin: "Kenya", pageFacts: page, process: "Washed" })
		).toEqual({
			elevation: "1800 MASL",
			notes: ["Blackberry", "Cocoa"],
			origin: "Kenya",
			process: "Washed",
			producer: null,
			region: null,
			roastLevel: null,
			variety: "SL28",
		});
	});

	test("Day Dream keeps the three page notes even when the feed found only citrus", () => {
		const pageFacts = { tastingNotes: ["Floral", "Stone Fruit", "Citrus"] };
		expect(mergedFacts({ pageFacts, roasterNotes: ["citrus"] }).notes).toEqual(
			pageFacts.tastingNotes
		);
		expect(
			mergedFacts({
				pageFacts,
				roasterNotes: ["stone-fruit", "Peach", "peach"],
			}).notes
		).toEqual([...pageFacts.tastingNotes, "Peach"]);
		expect(mergedFacts({ roasterNotes: ["Peach"] }).notes).toEqual(["Peach"]);
		expect(mergedFacts({}).notes).toEqual([]);
	});

	test("the eight-note limit preserves feed-only notes and page capitalization", () => {
		const pageFacts = {
			tastingNotes: [
				"Apple",
				"Berry",
				"Pear",
				"Tea",
				"Honey",
				"Rose",
				"Fig",
				"Lime",
			],
		};
		expect(
			mergedFacts({ pageFacts, roasterNotes: ["lime", "Cocoa"] }).notes
		).toEqual([
			"Apple",
			"Berry",
			"Pear",
			"Tea",
			"Honey",
			"Rose",
			"Lime",
			"Cocoa",
		]);
	});

	test("a more specific process can expand the feed without losing a method", () => {
		expect(
			mergedFacts({
				process: "Natural",
				pageFacts: { process: "Anaerobic Natural" },
			}).process
		).toBe("Anaerobic Natural");
		expect(
			mergedFacts({
				process: "Washed",
				pageFacts: { process: "Washed, Sugarcane" },
			}).process
		).toBe("Washed, Sugarcane");
		expect(
			mergedFacts({
				process: "Natural, Washed",
				pageFacts: { process: "Washed, Natural" },
			}).process
		).toBe("Natural, Washed");
		expect(
			mergedFacts({
				process: "Natural, Washed",
				pageFacts: { process: "Anaerobic Natural" },
			}).process
		).toBe("Natural, Washed");
	});

	test("a roast label in the roaster's copy can confirm the page when feed tags disagree", () => {
		const lot = { roastLevel: "Light", pageFacts: { roastLevel: "Medium" } };
		expect(
			mergedFacts({
				...lot,
				description: "Blend. Roast Level: Medium How We Like It",
			}).roastLevel
		).toBe("Medium");
		expect(
			mergedFacts({ ...lot, description: "Roast Level: Medium-Dark" })
				.roastLevel
		).toBe("Light");
		expect(mergedFacts(lot).roastLevel).toBe("Light");
	});

	test("legacy combined feed names do not repeat the two page producers", () => {
		const producers = ["Hazel Arias", "Nelsyn Yoseles"];
		expect(
			mergedFacts({
				producer: producers.join(" and "),
				pageFacts: { producers },
			}).producers
		).toEqual(producers);
	});

	test("the fact passage is one labelled line in a fixed order", () => {
		expect(
			factPassage(
				mergedFacts({ origin: "Kenya", pageFacts: page, process: "Washed" })
			)
		).toBe(
			"Origin: Kenya. Process: Washed. Variety: SL28. Elevation: 1800 MASL. Tasting notes: Blackberry, Cocoa."
		);
		expect(factPassage(mergedFacts({}))).toBeNull();
	});

	test("the canonical origin country and process family fill the passage only where the verbatim field is missing", () => {
		const canonical = {
			originCountry: "el_salvador",
			processFamily: "honey",
		} as const;
		expect(factPassage(mergedFacts({}), canonical)).toBe(
			"Origin country: El Salvador. Process family: Honey."
		);
		expect(
			factPassage(
				mergedFacts({ origin: "Kenya", process: "Washed" }),
				canonical
			)
		).toBe("Origin: Kenya. Process: Washed.");
		expect(canonicalOf({})).toEqual({});
		expect(canonicalOf({ canonicalFacts: canonical })).toEqual(canonical);
	});

	test("a lot is thin until process, variety and notes are all known", () => {
		expect(isThin({ process: "Washed" })).toBe(true);
		expect(
			isThin({ process: "Washed", roasterNotes: ["Peach"], variety: "SL28" })
		).toBe(false);
		expect(isThin({ pageFacts: page })).toBe(false);
	});

	/** Every field the page validator carries, as the feed would state them. */
	const complete = {
		elevation: "1800 MASL",
		process: "Washed",
		producer: "Gatomboya Factory",
		region: "Nyeri",
		roastLevel: "Light",
		roasterNotes: ["Peach"],
		variety: "SL28",
	};

	test("a page fact is missing until every field the page can state is known", () => {
		expect(hasMissingPageFacts(complete)).toBe(false);
		for (const key of Object.keys(complete)) {
			const { [key]: _dropped, ...rest } = complete as Record<string, unknown>;
			expect(hasMissingPageFacts(rest)).toBe(true);
		}
		// Page facts fill the feed's gaps.
		const { producer: _producer, ...feed } = complete;
		expect(
			hasMissingPageFacts({ ...feed, pageFacts: { producer: "Gatomboya" } })
		).toBe(false);
	});

	test("a look asks the page once, then not again inside the retry window", () => {
		const now = 1_000_000_000;
		expect(needsPageFacts({ process: "Washed" }, now)).toBe(true);
		expect(needsPageFacts({ copyFetchedAt: now - 1000 }, now)).toBe(false);
		expect(
			needsPageFacts({ copyFetchedAt: now - PAGE_FACTS_RETRY_MS - 1 }, now)
		).toBe(true);
		expect(needsPageFacts(complete, now)).toBe(false);
	});

	test("page facts stored by one read do not settle a lot that is still missing others", () => {
		const now = 1_000_000_000;
		expect(needsPageFacts({ pageFacts: { process: "Natural" } }, now)).toBe(
			true
		);
		expect(
			needsPageFacts(
				{
					copyFetchedAt: now - PAGE_FACTS_RETRY_MS - 1,
					pageFacts: { process: "Natural" },
					pageReads: 1,
				},
				now
			)
		).toBe(true);
	});

	test("a lot read MAX_PAGE_READS times is left as it is, however much is missing", () => {
		const now = 1_000_000_000;
		expect(
			needsPageFacts(
				{
					copyFetchedAt: now - PAGE_FACTS_RETRY_MS - 1,
					pageReads: MAX_PAGE_READS - 1,
				},
				now
			)
		).toBe(true);
		expect(
			needsPageFacts(
				{
					copyFetchedAt: now - PAGE_FACTS_RETRY_MS - 1,
					pageReads: MAX_PAGE_READS,
				},
				now
			)
		).toBe(false);
	});
});

describe("page evidence in the lot display", () => {
	test("a location picked twice stays a region unless the feed names the producer", () => {
		const pageFacts = { region: "El Cedral", producer: "El Cedral" };
		expect(mergedFacts({ pageFacts })).toMatchObject({
			region: "El Cedral",
			producer: null,
		});
		expect(mergedFacts({ pageFacts, producer: "Benjamin Paz" }).producer).toBe(
			"Benjamin Paz"
		);
	});
	test("a list of countries is an origin and a repeated lot title is not a region", () => {
		expect(
			mergedFacts({ pageFacts: { region: "Colombia, Brazil, Ethiopia" } })
		).toMatchObject({ origin: "Colombia, Brazil, Ethiopia", region: null });
		expect(
			mergedFacts({
				name: "Rwanda Gakenke",
				pageFacts: { region: "Rwanda Gakenke" },
			}).region
		).toBeNull();
		expect(
			mergedFacts({ pageFacts: { region: "Huila, Colombia" } })
		).toMatchObject({ origin: "Colombia", region: "Huila" });
	});
});

test("display removes sentence fragments before merging notes without editing the source", () => {
	const pageFacts = {
		tastingNotes: [
			"This chocolatey",
			"Black Cherry",
			"ends with black cherry",
			"elderflower in the cup",
		],
		producers: ["Alex Vargas'"],
	};
	expect(
		mergedFacts({
			pageFacts,
			roasterNotes: ["in a syrupy body", "with an apple"],
		})
	).toMatchObject({
		notes: ["Black Cherry", "elderflower", "apple"],
		producer: "Alex Vargas",
	});
	expect(pageFacts.tastingNotes).toHaveLength(4);
});
test("a package option or weak title match is not a variety", () => {
	expect(
		mergedFacts({ pageFacts: { variety: "Blend / Whole Bean" } }).variety
	).toBeNull();
	const lot = {
		name: "Spark",
		pageFacts: { variety: "Spark" },
		pageFactConfidence: { variety: 0.4 },
	};
	expect(mergedFacts(lot).variety).toBeNull();
	expect(mergedFacts({ ...lot, variety: "Bourbon" }).variety).toBe("Bourbon");
	expect(
		mergedFacts({
			name: "Gesha",
			pageFacts: { variety: "Gesha" },
			pageFactConfidence: { variety: 0.94 },
		}).variety
	).toBe("Gesha");
});
