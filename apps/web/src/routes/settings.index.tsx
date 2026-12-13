import { createFileRoute, redirect } from "@tanstack/react-router";

import { READ_ONLY } from "@/lib/env";

/**
 * /settings lands on the first tab, Account (owner, 2026-09-21): the page
 * that edits the name, handle and weight unit. In read-only archive mode it
 * lands on Appearance instead.
 */
export const Route = createFileRoute("/settings/")({
	beforeLoad: () => {
		throw redirect({
			replace: true,
			to: READ_ONLY ? "/settings/appearance" : "/settings/account",
		});
	},
});
