# Nouveau

A drop-alert service with a social layer for home coffee brewers: watches US specialty roasters' shops, catches the moments that matter, and gives coffee people a place to keep and share what they've tried.

## Language

**Roaster**: A specialty coffee roastery whose shop Nouveau watches. Roasters don't opt in; watching is done from public product pages. _Avoid_: Brand, vendor, shop (for the business; "shop" means the website)

**Lot**: One roasted coffee in a roaster's shop — the user-facing unit of a release. A lot has one or more bag sizes. Whole bean, ground, instant and steeped bags all count; the format doesn't matter, the coffee does. _Avoid_: Product in user-facing copy; "product" is fine in code and schema

**Non-lot**: A shop item that is not one roasted coffee, so it never enters the catalog: brewing equipment, merch, tea and other consumables, gift cards, subscriptions, bundles and samplers (several coffees or none), capsules and pods (a format duplicate of a lot), canned and ready-to-drink coffee. Decided at extraction from the shop's own product type, tags and title (build spec §16). _Avoid_: Junk, noise in code and docs; the shop item is legitimate, it just isn't a lot

**Variant**: A bag size of a lot, carrying its own price and stock state. _Avoid_: SKU, size option

**Drop**: The release of a new lot by a roaster — the moment Nouveau exists to catch. Used loosely in the wild for any limited release; here it means "new lot appeared on a watched shop."

**Drop event**: A detected change on a watched roaster's shop that warrants notifying watchers: new lot, back-in-stock, or a downward price move. Sold-out states and upward price moves are observations, not drop events; they are stored for stats and never notify. _Avoid_: Alert (an alert is the notification sent about a drop event, not the event itself)

**Watch**: A user's following relationship with a roaster. One user watches many roasters. The watch is the unit that carries health. _Avoid_: Follow, subscription, watchlist item

**Watch status**: The health state of a watch, derived from its roaster's crawl source: watching, stale, or crawl-failed. Exists so silence is never mistaken for "nothing new." If a watch can't be confirmed healthy, the user sees that.

**Crawl source**: The per-roaster pipeline state that a watch's health derives from. One roaster has one source. _Avoid_: Crawler, job

**Source mode**: How a crawl source reads its shop, decided once by the platform ladder (ADR-0006): the Shopify feed, the WooCommerce Store API, or product pages read one at a time. Every mode produces the same lots and variants; nothing downstream knows which one ran. _Avoid_: Platform (that's the shop's software; the mode is Nouveau's choice of how to read it), html mode (retired)

**Baseline crawl**: A roaster's first successful crawl, which populates its lot catalog and fires no drop events. Alerts start from the second crawl. A source with no baseline is not yet alert-worthy. _Avoid_: Seeding, initial crawl

**Archived lot**: A lot that has been absent from three consecutive successful crawls. Archived lots can't fire back-in-stock events; they remain in history. _Avoid_: Sold out (sold-out is a stock state, not an archive state)

**Local scene**: A saved view of roasters near a location the user entered (city, zip). The user's own coffee geography, as opposed to the curated directory.

**Taste profile**: A user's preferences used for matching drops to people. Deferred beyond launch; at launch, matching is follow-based (everything from roasters you follow).

**Submission**: A user's attempt to add a roaster by pasting its URL. Validated automatically; a submission becomes a roaster when its baseline crawl succeeds, or fails visibly with a retry. _Avoid_: Request, suggestion

**Handle**: The short name that addresses a user (`/$user`) or a roaster (`/roaster/$roaster`, where it is also called the slug) in a URL. Unique within its kind; never a reserved route name. _Avoid_: Username (for users, the handle is not a login), id

**Alert inbox**: The per-user AgentMail address that receives the user's alert emails. Provisioned at first sign-in; one per user. _Avoid_: Email address (that's the Google account's), mailbox

**Degraded alert**: An alert sent when structured extraction failed but the raw page shows something changed. Worse data beats no alert.

**Log**: A user's record of trying a lot: the lot, an optional rating, optional personal notes, and when it was logged. The unit of the social layer; logs are public. _Avoid_: Review, check-in, entry

**Save**: Putting a lot on one's try list. Private, no email, no watch; a save is an intention, a log is a record. _Avoid_: Bookmark, wishlist, favourite

**Try list**: A user's private list of saved lots, the ones they want to try. Shown only to its owner, on their profile. _Avoid_: Want to try (the old section title), saved coffees (the table's name is fine in code)

**Rating**: A log's 1–5 star score, half steps allowed. A log can exist without one. _Avoid_: Score, stars (stars are the display, not the value)

**Notes**: The taster's own words on a log. _Avoid_: Tasting notes unqualified — unqualified "tasting notes" means the roaster's (see Roaster notes), and an alert email's summary is neither

**Personal tasting notes**: The taster's own descriptors for a lot, recorded on a log and kept apart from the roaster's notes so the two can disagree. Shape undecided (ADR-0016). _Avoid_: Notes (that's the prose), tags

**Roaster notes**: Tasting descriptors taken from the roaster's own copy — description prose and tags on the lot's shop page. Only descriptors literally present count; nothing is invented. _Avoid_: AI summary (that's the alert email's generated line)

**Page facts**: Facts from a lot's rendered shop page include process, variety, region, elevation, producer, roast level and tasting notes. Nouveau reads the page text, the theme's notes element and labelled facts in image alt text. Automatic reads require a missing fact and a purchasable size. They stop after three reads per lot, at least a day apart. Nouveau merges notes and producer names, accepts more specific processes that preserve each feed method, and uses a labelled roast in the description to resolve disagreements. Other page values fill gaps in the feed. _Avoid_: Enrichment, scrape results

**Thin lot**: A current lot with no process, no variety or no notes after its feed facts and page facts are merged. The lot page's badge. A page read is due more widely: whenever any page fact is missing. _Avoid_: Incomplete, sparse

**Profile**: A user's public page (`/$user`): their logs, ratings and notes. One per user. Viewed by its owner, the same page is where they manage their logs, watches and try list; those last two never show to anyone else. _Avoid_: Account (that's the sign-in and its settings); Taste profile (that's the deferred matching concept)

**Activity feed**: The public feed of recent logs across all users (`/activity`). _Avoid_: Timeline, social feed; the drop feed is the other feed and stays distinct

**Drop feed**: The public feed of recent drop events across all watched roasters (`/drops`). _Avoid_: Feed unqualified, news

**Lot page**: The lot's own public page (`/roaster/$roaster/$lot`): its published copy, its roaster, and its logs. Every surface naming a lot links here, and saving, logging and rating a lot start here. _Avoid_: Product page (that's the roaster's shop URL the lot page links out to)

**Trace**: The record of one page read: what the page said, what Jev was asked, what it answered for every candidate line, note and sentence, what the cut made of it, and whether the verifier kept it. Every page read leaves one, and it is kept for a few days, not forever. _Avoid_: Log (that's a taster's record), audit row, debug output

**Pipeline run**: A short sequence of traced page reads over one roaster's lots that a signed-in person started from the workbench, to watch the pipeline work. A run stores what it reads, as the sweep would. _Avoid_: Job, batch, sweep (that's the crawl-end read the crawler schedules on its own)

**Workbench**: The unlisted page (`/nerd-stuff`) that shows traces and drives pipeline runs. A viewer over what the pipeline already does; it is not a second pipeline. _Avoid_: Admin, dashboard, debug page
