import { api } from "@nouveau/backend/convex/_generated/api";
import { useNavigate } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { useEffect } from "react";

import { PageLoader } from "@/components/page";
import { READ_ONLY } from "@/lib/env";

/**
 * The retired private routes (/watches, /saved) land on the owner's /$user
 * view, where that content now lives (ADR-0011, ADR-0016). Signed out,
 * home; there is nothing private to show.
 */
export const OwnProfileRedirect = () => {
	const me = useQuery(api.users.getCurrentUser, READ_ONLY ? "skip" : {});
	const navigate = useNavigate();
	useEffect(() => {
		if (READ_ONLY) {
			void navigate({ replace: true, to: "/" });
			return;
		}
		if (me === undefined) {
			return;
		}
		if (me === null) {
			void navigate({ replace: true, to: "/" });
			return;
		}
		void navigate({
			params: { user: me.handle ?? me.id },
			replace: true,
			to: "/$user",
		});
	}, [me, navigate]);
	return <PageLoader />;
};
