import { api } from "@nouveau/backend/convex/_generated/api";
import type { Id } from "@nouveau/backend/convex/_generated/dataModel";
import { createFileRoute, getRouteApi } from "@tanstack/react-router";
import { useConvexAuth, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";

import { CheckNowButton } from "@/components/check-now-button";
import { DropTable } from "@/components/drop-index";
import { Loader } from "@/components/loader";
import { Lots } from "@/components/lots";
import {
	EmptyLine,
	MissingPage,
	Page,
	PageLoader,
	PageTitle,
	SectionHeading,
} from "@/components/page";
import { StatusChip } from "@/components/status-chip";
import { WatchButton } from "@/components/watch-button";
import { DEMO, READ_ONLY } from "@/lib/env";
import { plural } from "@/lib/format";
import { ledeClass } from "@/lib/ui";
import { useDocumentTitle } from "@/lib/use-document-title";

const route = getRouteApi("/roaster/$roaster/");

const DropHistoryBody = ({
	history,
}: {
	history: FunctionReturnType<typeof api.feed.roasterFeed> | undefined;
}) => {
	if (history === undefined) {
		return (
			<div className="py-16">
				<Loader />
			</div>
		);
	}
	if (history.length === 0) {
		return (
			<EmptyLine>
				{READ_ONLY
					? "No alert-worthy drops recorded in this archive."
					: "No new lots, restocks or price drops since the first catalog check."}
			</EmptyLine>
		);
	}
	return <DropTable className="mt-8" rows={history} showRoaster={false} />;
};

const DropHistory = ({ roasterId }: { roasterId: Id<"roasters"> }) => {
	const history = useQuery(api.feed.roasterFeed, { roasterId });
	return (
		<section aria-labelledby="drops-heading">
			<SectionHeading count={history?.length} id="drops-heading">
				Drop history
			</SectionHeading>
			<DropHistoryBody history={history} />
		</section>
	);
};

/**
 * One roaster: name at title scale, city and watcher count under it, the
 * honest status line with Check now beside it, Watch on the right baseline.
 * Then every alert-worthy drop as a table, then the whole lot catalog.
 */
const RoasterComponent = () => {
	const { roaster: slug } = route.useParams();
	const roaster = useQuery(api.roasters.getBySlug, { slug });
	const { isAuthenticated } = useConvexAuth();
	const signedIn = !READ_ONLY && isAuthenticated;
	useDocumentTitle(roaster?.name);

	if (roaster === undefined) {
		return <PageLoader />;
	}
	if (roaster === null) {
		return (
			<MissingPage linkLabel="Browse the roasters" to="/roasters">
				No roaster at this address.
			</MissingPage>
		);
	}

	return (
		<Page>
			<PageTitle title={roaster.name}>
				{signedIn && <WatchButton roasterId={roaster.id} />}
			</PageTitle>
			<p className={ledeClass}>
				{roaster.city}, {roaster.state}
				{(!DEMO || roaster.followerCount > 0) && (
					<>
						<span aria-hidden className="mx-2">
							·
						</span>
						<span className="tnum">
							{plural(roaster.followerCount, "watcher")}
						</span>
					</>
				)}
			</p>
			<div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1">
				<StatusChip status={roaster.status} />
				{signedIn && (
					<CheckNowButton roasterId={roaster.id} status={roaster.status} />
				)}
			</div>

			{DEMO && roaster.status.sampled && (
				<p className="text-muted-foreground mt-2 text-sm">
					This demo shows a sample of the shop. Each check covers up to 30
					coffees and a selection of sizes and grinds.
				</p>
			)}
			<div className="mt-12 md:mt-16">
				<Lots roasterId={roaster.id} slug={roaster.slug} />
			</div>
			<div className="mt-16 md:mt-24">
				<DropHistory roasterId={roaster.id} />
			</div>
		</Page>
	);
};

export const Route = createFileRoute("/roaster/$roaster/")({
	component: RoasterComponent,
	head: () => ({ meta: [{ title: "Roaster | Nouveau" }] }),
});
