import { createFileRoute, redirect } from "@tanstack/react-router";

import { READ_ONLY } from "@/lib/env";

/**
 * Find my next bag is a pane, not a page (ADR-0017, amendment of
 * 2026-09-20). The old address still works: it opens the pane over the
 * landing, or redirects to About in read-only archive mode.
 */
export const Route = createFileRoute("/next-bag")({
	beforeLoad: () => {
		if (READ_ONLY) {
			throw redirect({ to: "/about" });
		}
		throw redirect({ search: { bag: true }, to: "/" });
	},
});
