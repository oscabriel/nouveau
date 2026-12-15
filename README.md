# Nouveau

[Nouveau](https://nouveau.coffee) tracks coffee releases, restocks and price drops. The demo starts with Blossom, Coava, East Pole, Heart, La Colombe and Madcap. Anyone can browse the catalog, tasting logs and pipeline traces. Only the admin can sign in with Google, refresh inventory, save coffees, log tastings or run the recommendation agent. Saved coffees are private.

The [read-only archive](https://artful-chameleon-402.convex.site) keeps the historical catalog from the Convex All Gas Hackathon. The [build log](hackathon.md) describes the original application.

## On-demand demo

1. Sign in with the Google account configured for the demo. For a faster presentation, press **Refresh catalog** ahead of time and wait for the shops to finish. Recommendations require verified US dollar prices from the past hour. If no shop qualifies, submitting or retrying a shortlist requests a catalog refresh and waits up to a minute for inventory before calling OpenAI. This uses the same daily shop budget as a manual refresh.
2. Open a lot and compare the roaster's notes with its bag sizes and prices. The landing table shows up to three in-stock lots per shop. The first crawl sets a baseline, so Drops can be empty.
3. Open [Pipeline](https://nouveau.coffee/nerd-stuff), select a roaster and start a run. Each run reads up to three product pages. Select a row to inspect the evidence and Jev's answers.
4. Try **Find my next bag** with "I like dark chocolate. Recommend one bag under $30 and at least 250 grams. Decaf is fine." Leave **Include my logs** off unless you want to share recent tasting logs with OpenAI. If OpenAI rejects authentication, replace `OPENAI_API_KEY` on the demo deployment. The workbench and recommendations use external provider accounts. Their quotas and charges are separate from Convex.

Under **Roasters**, choose [Add a roaster](https://nouveau.coffee/roasters/submit) and enter a US shop's coffee page, name, city and state. The first successful check lists the shop publicly and adds it to the admin's watches. Retry failed reads under **Your submissions**. The admin can submit three shops per day and have five pending or active submissions at a time.

Submissions, retries, individual checks and catalog refreshes share a daily budget of 24 shop checks. A full refresh skips shops checked in the past ten minutes and submissions awaiting their first successful read. The demo reads the first Shopify or WooCommerce feed page and keeps the first 30 distinct coffees per check. If those coffees have more than 120 variants, each gets an equal allowance, with available sizes first. The roaster page flags sampled catalogs. Lots outside a sample have unknown stock and accrue no archive strikes. Shops without a supported feed can use Firecrawl credits for the collection and up to 30 product pages per check. Recommendation refreshes skip those shops. The demo skips raw captures, background enrichment, shadow classification, automatic page reads and email. No cron runs in this checkout.

Cloudflare serves `nouveau.coffee` from the `nouveau` Worker. Its backend is the Convex development deployment `cool-giraffe-632`. Changes pushed by `convex dev` on that deployment affect the live site.

Set `SITE_URL=https://nouveau.coffee` and `WRITES_ENABLED=admin` on that backend. Set `DEMO_PRESENTER` to the admin's verified Google email. Google returns to `https://cool-giraffe-632.convex.site/oauth/google/callback` and Convex redirects back to the website. To pause writes, remove `WRITES_ENABLED` and keep `DEMO_PRESENTER` set.

Convex Auth 2.1 uses deployment-managed signing keys. Google links live in the `authGoogle` component. Keep these links and the corresponding `users` rows together when pruning data. A link without its user blocks the next login.

Run these commands from the repository root to publish the backend and Cloudflare frontend, refresh the catalog and check usage.

```sh
export CONVEX_DEPLOYMENT=dev:cool-giraffe-632
(cd packages/backend && bunx convex dev --once)
bun run deploy:coffee
(cd packages/backend && bunx convex run seed:refreshDemo)
(cd packages/backend && bunx convex deployment usage)
```

The refresh command seeds any missing demo roasters. Check the [team usage dashboard](https://dashboard.convex.dev/t/oscargabriel/settings/usage) for usage across projects. Deployment limits cover calls and action compute. Other team activity and public page views also count toward the free allowance.

## How the full application worked

Everything runs on Convex: backend, database and host. A cron every five minutes claims the crawl sources that are due; realtime queries drive the landing index, `/drops` and the panes; file storage keeps each crawl's raw capture; full-text search finds a lot by name; Google sign-in runs through Convex Auth. `@convex-dev/workpool` serializes alert sends and agent runs, `@convex-dev/aggregate` updates follower counts in the same transaction as a watch, and `@convex-dev/rate-limiter` paces Check now and next-bag quotas. The site is served by `@convex-dev/static-hosting` at artful-chameleon-402.convex.site, with the realtime API at artful-chameleon-402.convex.cloud.

The crawler commits catalog updates and drop events in retryable batches. A final mutation records the capture, updates crawl health and sets the next due time. A roaster's first crawl fills its catalog and fires nothing; from the second on, a new lot, a back-in-stock or a price drop becomes a drop event. Events feed the landing index and `/drops`, and every alert-worthy one fans out to the roaster's unmuted watchers inside the transaction that emitted it. One notifications-ledger row per (user, event) doubles as the one-email-per-event dedupe guard; sends go through the workpool, and AgentMail delivers from one shared inbox to each watcher's own email, replies threaded in that inbox, with each send's pending, sent and delivered lifecycle read live into the activity feed.

A probe at submission reads each new roaster's shop once and picks how it's crawled: Shopify's catalog feed where the shop publishes one, WooCommerce's Store API where it doesn't, and change-tracked page reads through Firecrawl for the rest. Feed or no feed, Firecrawl fetches every lot's product page, its rendered HTML first and the shop's own page as fallback, all under a token-bucket budget, and hands it to TypeSafe's Jev. The page text is split into lines, and those lines are the options Jev answers: one Choice per fact picks the line holding it (producer, region, elevation, process, roast level, variety), closed-vocabulary Choices pin origin country, process family, roast level band and altitude band, and every note-shaped line gets a yes-or-no Noul. The app cuts the value out of the winning line and verifies it against the page before it stores anything. Reads run at crawl time for lots still missing facts, and a viewer reaching a thin lot first triggers the read on view. Jev also shadows the lot classifier's ambiguous tail, recording without acting.

"Find my next bag" is an OpenAI agent loop on `@convex-dev/agent`. `gpt-5.6-luna` runs through the Responses API with `store: false` and effort low, one fresh thread per run, with tools over the internal queries: search the catalog, read a lot's page under the same Firecrawl budget, check price and stock, and read the user's logs only on consent. Each `pickLot` call hands over one validated lot; the server re-checks ids, stock and price at handoff and again on read; cards stream into the pane while the run continues.

The design is one column, black type on a white ground, hairline tables, and Thornton's 1808 Coffea arabica plate for the only color. [DESIGN.md](DESIGN.md) is the record; the decisions behind the product are in `.agents/docs/adr/`.

## Repository

```
apps/web              Vite + React 19 + TanStack Router, Tailwind 4
packages/backend      Convex functions, schema, crons, tests (vitest + convex-test)
packages/ui           Shared styles and primitives
.agents/docs          ADRs, work plan, Convex and code-standard guidelines
CONTEXT.md            The domain vocabulary
DESIGN.md             The design record
```

Convex components in use: `@convex-dev/auth` (Google OAuth), `@convex-dev/agent`, `@convex-dev/aggregate`, `@convex-dev/rate-limiter`, `@convex-dev/static-hosting`, `@convex-dev/workpool`, `@agentmail/convex`, `@firecrawl/firecrawl-convex`.

## Running it

Requires [Bun](https://bun.sh) and a Convex account.

```sh
bun install
bun run dev:setup      # first time: creates or links the Convex dev deployment
bun run dev            # convex dev watcher + Vite on localhost:3004
```

`bun run dev:setup` writes `packages/backend/.env.local` with `CONVEX_DEPLOYMENT` and `CONVEX_URL`. Put the same URL in `apps/web/.env` as `VITE_CONVEX_URL`.

The backend reads these from the Convex deployment's environment (set them in the dashboard or with `npx convex env set`):

| Variable | Used for |
| --- | --- |
| `SITE_URL` | The browsed origin, allowed as an auth redirect target |
| `AUTH_GOOGLE_CLIENT_ID`, `AUTH_GOOGLE_CLIENT_SECRET` | Google OAuth through Convex Auth |
| `AGENTMAIL_API_KEY` | The shared alert inbox and outgoing alert emails |
| `FIRECRAWL_API_KEY`, `FIRECRAWL_WEBHOOK_SECRET` | Reading product pages the feed left thin |
| `OPENAI_API_KEY` | Find my next bag |
| `TYPESAFE_API_KEY` | Jev, the page reader's span picker |

## Checks

```sh
bun run check-types                     # tsc in both packages
bun x ultracite check                   # lint and format (bun x ultracite fix to apply)
cd packages/backend && bunx vitest run  # backend tests
cd apps/web && bunx vitest run          # web tests, including the site tool contracts
```

## Site tools (WebMCP)

The web app registers seven tools on `document.modelContext` for browser agents (`apps/web/src/lib/site-tools.ts`). Reads: `get_context` (where the user is), `find_available_lots` (in-stock lots under a budget, from the same bounded catalog search the next-bag agent runs, via `packages/backend/convex/catalogSearch.ts`), `get_lot`, `list_saved_lots`. Writes: `save_lot`, `unsave_lot` (the private try list, nothing else), and `open_page` (home, saved, a roaster, or a lot). Lots are addressed by roaster slug and lot handle, never by id, and no tool takes or returns a user id. A tool never throws: every failure is `{ok: false, error: {code, message}}`, including `cancelled` (the client's AbortSignal fired before the next step; a write already sent still completes and its receipt says so) and `backend_error`. To act as the agent locally, run the dev server, then drive the system Chromium (153 or newer) through `scripts/webmcp-harness.ts`:

```sh
bun run webmcp list                                     # the tools the home page registers
bun run webmcp call find_available_lots '{"preferences":"floral washed","maxPriceCents":3000}'
bun run webmcp call get_lot http://127.0.0.1:3004/roaster/<roaster>/<lot>
bun run webmcp call open_page '{"page":"saved"}'        # pageAfter in the output shows where it landed
bun run webmcp call save_lot --headed --profile /tmp/nv # sign in once in that window, run again to save
```

This proves registration and the handlers in a real browser. In the ChatGPT desktop app, open the live app in its built-in browser and the seven tools appear under Site tools in the address bar, and the assistant calls them through the same signed-in page.

## Deploying the read-only archive

The archive still uses the older Convex Auth alpha. Before deploying this checkout there, review the [Convex Auth migration notes](https://github.com/get-convex/convex-auth/blob/main/CHANGELOG.md) and plan for existing sessions and account links. The demo migration only covered `cool-giraffe-632`.

```sh
bun run deploy
```

This builds `apps/web` against `apps/web/.env.production`, pushes the functions and schema to `artful-chameleon-402`, and uploads the static bundle to Convex static hosting, which serves it at the `*.convex.site` URL above.
