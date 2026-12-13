import { api } from "@nouveau/backend/convex/_generated/api";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useConvexAuth, useQuery } from "convex/react";
import { useRef, useState } from "react";

import { DropIndex, DropTable } from "@/components/drop-index";
import { LatestTiles } from "@/components/latest-tiles";
import { Loader } from "@/components/loader";
import { NextBagLink } from "@/components/next-bag-sheet";
import { SignInCta } from "@/components/sign-in-cta";
import { BRANCH_HEIGHT, BRANCH_SRC, BRANCH_WIDTH } from "@/lib/branch";
import { DEMO, READ_ONLY } from "@/lib/env";
import { primaryButtonClass } from "@/lib/ui";

/*
 * Direction contract (owner-pinned references, 2026-09-16):
 * THESIS: Nouveau is an index, not a store. One column, centered, sparse;
 *   the page refuses the two-column pitch-plus-feed landing and every card.
 * OWN-WORLD: white ground, black type, one grey, hairline rules, square
 *   corners. Grotesk caps labels at 11px tracked; a Garamond for the
 *   wordmark, the titles and the one sentence of prose (amended 2026-09-21,
 *   was grotesk wordmark + serif lede only). No accent color; the only color
 *   is the coffee itself (Thornton's 1808 Coffea arabica branch, lot photos).
 * STORY: a visitor sees the name with the specimen through it, one
 *   sentence, three lots, then the whole recent index; they open a lot, a
 *   roaster, or sign in.
 * FIRST VIEWPORT: caps nav top; the NOUVEAU wordmark spanning the width with
 *   the branch threaded through the V; serif sentence; the primary button
 *   (sign in, or Find my next bag signed in, ADR-0014); LATEST/SHUFFLE and
 *   the tiles start just above the fold at 1440x900.
 * FORM: reference-pinned (theindex.website structure, vanschneider.com
 *   row hover). Code-led, no comp.
 */

/** How many drop events the landing index lists. */
const INDEX_LIMIT = 50;

/**
 * The one filled control, shared slot: sign in signed out, Find my next bag
 * signed in (ADR-0014). Same block, same height; copy and destination differ
 * by state.
 */
const PrimarySlot = () => {
	const { isAuthenticated, isLoading } = useConvexAuth();
	if (READ_ONLY || (DEMO && !isAuthenticated)) {
		return (
			<Link className={primaryButtonClass} to="/roasters">
				Browse the roasters
			</Link>
		);
	}
	if (isLoading) {
		return null;
	}
	if (isAuthenticated) {
		return <NextBagLink />;
	}
	return <SignInCta />;
};

/**
 * The branch behind the V: a link to the species' Wikipedia article, with a
 * soft glow inside the drawing that follows the cursor (owner, 2026-09-21).
 * The glow is a radial gradient masked to the webp's own alpha, so it lights
 * the leaves and berries and never the paper around them. It blends with
 * soft-light at low alpha and a long falloff, so it lifts the drawing's own
 * tones like a sheen instead of painting a white disc over them. Mouse only: the
 * position updates on mouse pointer moves, and `motion-reduce` hides the
 * layer. The V stays in front and outside the link, but ignores the pointer
 * so the glow keeps following the cursor across the letter.
 */
const BranchLink = () => {
	const [lit, setLit] = useState(false);
	const glowRef = useRef<HTMLSpanElement | null>(null);
	return (
		<a
			aria-label="Coffea arabica on Wikipedia"
			className="absolute top-1/2 left-1/2 z-10 block h-[2.05em] -translate-x-1/2 -translate-y-[54%]"
			href="https://en.wikipedia.org/wiki/Coffea_arabica"
			onPointerLeave={() => {
				setLit(false);
			}}
			onPointerMove={(event) => {
				if (event.pointerType !== "mouse") {
					return;
				}
				// The position goes straight onto the element as two custom
				// properties; React state flips only when the glow turns on.
				const box = event.currentTarget.getBoundingClientRect();
				const glow = glowRef.current;
				if (glow !== null) {
					const x = ((event.clientX - box.left) / box.width) * 100;
					const y = ((event.clientY - box.top) / box.height) * 100;
					glow.style.setProperty("--glow-x", `${x}%`);
					glow.style.setProperty("--glow-y", `${y}%`);
				}
				setLit(true);
			}}
			rel="noreferrer"
			target="_blank"
		>
			<img
				alt=""
				className="h-full w-auto max-w-none"
				fetchPriority="high"
				height={BRANCH_HEIGHT}
				src={BRANCH_SRC}
				width={BRANCH_WIDTH}
			/>
			<span
				aria-hidden
				className={`pointer-events-none absolute inset-0 mix-blend-soft-light transition-opacity duration-300 motion-reduce:hidden ${
					lit ? "opacity-100" : "opacity-0"
				}`}
				ref={glowRef}
				style={{
					background:
						"radial-gradient(circle at var(--glow-x, 50%) var(--glow-y, 50%), rgb(255 255 255 / 0.3), transparent 60%)",
					maskImage: `url(${BRANCH_SRC})`,
					maskSize: "100% 100%",
					WebkitMaskImage: `url(${BRANCH_SRC})`,
					WebkitMaskSize: "100% 100%",
				}}
			/>
		</a>
	);
};

/**
 * The wordmark (owner's mock, 2026-09-21): NOUVEAU in Garamond italic
 * spanning the viewport, three layers deep. NOU and EAU sit at the back, the Thornton
 * branch in front of them, and the V in front of the branch, so the branch
 * threads through the word instead of sitting beside it. The letters are
 * hidden from assistive tech (the h1 carries the name); the branch link is
 * not, so it stays reachable.
 */
const Wordmark = () => (
	<h1
		aria-label="Nouveau"
		className="relative w-full font-serif text-[17.5vw] leading-none font-normal tracking-[-0.01em] uppercase italic"
	>
		<span className="flex items-baseline justify-center">
			<span aria-hidden="true">Nou</span>
			<span className="relative inline-block">
				<BranchLink />
				<span aria-hidden="true" className="pointer-events-none relative z-20">
					V
				</span>
			</span>
			<span aria-hidden="true">eau</span>
		</span>
	</h1>
);

const DemoCatalog = () => {
	const rows = useQuery(api.feed.demoCatalog, {});
	if (rows === undefined) {
		return <Loader />;
	}
	if (rows.length === 0) {
		return (
			<Link className="underline" to="/roasters">
				Browse all roasters
			</Link>
		);
	}
	return (
		<section aria-labelledby="catalog-heading">
			<div className="flex items-baseline justify-between gap-4">
				<h2 className="text-lg md:text-2xl" id="catalog-heading">
					In stock <span className="tnum text-xs">({rows.length})</span>
				</h2>
				<Link
					className="text-muted-foreground hover:text-foreground text-sm underline"
					to="/roasters"
				>
					Browse all roasters
				</Link>
			</div>
			<DropTable className="mt-6" rows={rows} />
		</section>
	);
};

/** One page for both states (ADR-0014); only the primary slot differs. */
const LandingComponent = () => {
	const feed = useQuery(api.feed.globalFeed, { limit: INDEX_LIMIT });
	return (
		<main>
			<section className="flex flex-col items-center px-5 pt-[14vw] text-center md:pt-[9vw]">
				<Wordmark />
				<p className="mt-[9vw] max-w-[44rem] font-serif text-[1.5rem] leading-[1.25] text-balance md:text-[1.875rem]">
					Never forget your favorite cup of coffee or miss the next big drop.
				</p>
				<div className="mt-6 min-h-11">
					<PrimarySlot />
				</div>
			</section>

			{feed === undefined ? (
				<div className="py-24">
					<Loader />
				</div>
			) : (
				<>
					<div className="mt-16 px-5 md:mt-14 md:px-10">
						<LatestTiles />
					</div>
					<div className="mt-16 space-y-16 px-5 md:mt-20 md:px-10">
						{(!DEMO || feed.length > 0) && <DropIndex rows={feed} />}
						{DEMO && <DemoCatalog />}
					</div>
				</>
			)}
		</main>
	);
};

export const Route = createFileRoute("/")({
	component: LandingComponent,
});
