import { api } from "@nouveau/backend/convex/_generated/api";
import { useQuery } from "convex/react";

import { Loader } from "@/components/loader";
import { LogCard } from "@/components/log-card";
import { PageTitle } from "@/components/page";
import { DEMO, READ_ONLY } from "@/lib/env";

/**
 * The global activity feed (build spec §14.3): recent logs, newest first,
 * under the Activity title with the count. Public. The viewer's own rows
 * get EDIT and DELETE instead of the Save toggle, as on the lot page.
 */
export const ActivityFeed = () => {
	const feed = useQuery(api.logs.recentLogs, {});
	const me = useQuery(api.users.getCurrentUser, READ_ONLY ? "skip" : {});
	return (
		<>
			<PageTitle
				count={
					feed === undefined || feed.length === 0 ? undefined : feed.length
				}
				lede={
					READ_ONLY
						? "Tasting logs captured during the live run."
						: "Public tasting notes and ratings for coffees in the catalog."
				}
				title="Activity"
			/>
			<div className="mt-12 md:mt-16">
				{feed === undefined && <Loader />}
				{feed !== undefined && feed.length === 0 && (
					<p className="text-muted-foreground max-w-prose text-sm">
						{READ_ONLY || (DEMO && !me)
							? "No public tasting logs yet."
							: "No logs yet. Open a lot you have tried and log it."}
					</p>
				)}
				{feed !== undefined && feed.length > 0 && (
					<div>
						{feed.map((log) => (
							<LogCard
								isMine={!READ_ONLY && log.user.id === me?.id}
								key={log.logId}
								log={log}
							/>
						))}
					</div>
				)}
			</div>
		</>
	);
};
