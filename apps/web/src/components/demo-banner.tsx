import { api } from "@nouveau/backend/convex/_generated/api";
import { Link } from "@tanstack/react-router";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";

import { describeMutationError } from "@/lib/errors";

export const DemoBanner = () => {
	const { isAuthenticated } = useConvexAuth();
	const refresh = useMutation(api.seed.refreshAsPresenter);
	const [busy, setBusy] = useState(false);
	const roasters = useQuery(api.roasters.listActive);
	const checking = busy || roasters?.some((r) => r.status.checking);
	const oldest = Math.min(
		...(roasters ?? []).map((r) => r.status.lastSuccessAt ?? 0)
	);
	const onRefresh = async () => {
		setBusy(true);
		try {
			const started = await refresh({});
			toast(
				started
					? "Checking the roasters now."
					: "Already checked within the last ten minutes."
			);
		} catch (error) {
			toast.error(
				describeMutationError(error, "Could not refresh the catalog.")
			);
		}
		setBusy(false);
	};
	return (
		<div className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 border-b px-5 py-2 text-xs leading-snug md:px-10">
			<span>
				Inventory updates on request. Email is off.{" "}
				{isAuthenticated ? "" : "Only the admin can sign in."}
			</span>
			{Number.isFinite(oldest) && oldest > 0 && (
				<span>
					Oldest check{" "}
					{new Date(oldest).toLocaleString(undefined, {
						dateStyle: "short",
						timeStyle: "short",
					})}
				</span>
			)}
			<Link className="underline" to="/nerd-stuff">
				Jev extraction
			</Link>
			{isAuthenticated && (
				<button
					className="text-foreground underline disabled:no-underline"
					disabled={checking}
					onClick={onRefresh}
					type="button"
				>
					{checking ? "Checking…" : "Refresh catalog"}
				</button>
			)}
		</div>
	);
};
