/**
 * Quiet hairline banner shown in read-only archive mode so visitors know the
 * catalog is a frozen snapshot from the Convex All Gas Hackathon.
 */
export const ArchiveBanner = () => (
	<div className="text-muted-foreground border-b px-5 py-2 text-xs leading-snug md:px-10">
		<p>
			Read-only archive of the Convex All Gas Hackathon build. Live crawling,
			alerts, and sign-in are paused.
		</p>
	</div>
);
