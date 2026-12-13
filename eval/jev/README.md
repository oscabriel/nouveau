# Jev extraction benchmark

Open [the evaluation](https://nouveau.coffee/nerd-stuff?view=evaluation) to inspect the saved predictions by field. The browser runs the same scoring code as the CLI. It never starts an evaluation or sends page text to a provider.

## Data

We paired the local jev-think-test labels and page snapshots by ID, shop and title. We included all 47 items marked labeled with review notes dated September 23, 2026. Five Onyx entries marked drafted on September 24 also had the labeled flag. We excluded them.

The reference file contains the reviewed labels for shared fields and a SHA-256 digest of each input. It omits the source page text. Each digest covers the JSON array of ID, shop, title, product type, tags and page text, in that order.

We score two tasks separately.

- Nouveau classifies all 47 items using feed rules on the title, tags and product type.
- For all 35 reference coffees, Nouveau runs its page questions and validation on the title and saved page text. It makes one Jev request per coffee, even if the feed classifier would have missed that coffee. The predictions come from Nouveau. The original project's model outputs play no role.

Reviewers could also see metadata and descriptions that Jev did not receive. The saved text reflects the original project's page reducer. This measures extraction on those inputs. It leaves out live fetching, HTML reduction and the final feed merge. The four shops differ from the six on the demo site.

## Scoring

Category accuracy compares exact enum choices. An explicit `not_stated` can match. A missing answer invalidates the run. The report counts correct absences separately.

For each extracted field, precision is matched values divided by accepted values. Recall is matched values divided by reference values. Each distinct value counts once per page and field. Matching ignores case, accents and punctuation. We standardize meter units and range separators, and split comma-separated region answers. A short substring cannot match an entire name. These rules are stricter than the original project's whole-word containment check.

We exclude fields with incompatible meanings, such as Nouveau's free-text variety and the source project's variety enum.

## Precision comparison

The original single-name predictions are in `single-producer.json`. The first multi-producer run is in `before-precision.json`. The current results are in `run.json`. All three use the same model, snapshots, reviewed labels and exact matching rules.

The first multi-producer run found 40 of 55 names with three extras. The current extractor gives Jev a verbatim excerpt for each proposed name, rejects incomplete labels and distinguishes a proper name from a generic property suffix. It still asks about up to 18 candidates, keeps up to six names at 50% or higher and falls back to a line choice when appropriate. It found 46 names with one extra. The page names that additional person as a co-manager, but the reviewed list omits her.

The current extractor finds complete tasting phrases inside long paragraphs. It removes texture-only terms and avoids counting a vocabulary word twice when Jev also accepts a longer phrase. The first multi-producer run matched 105 of 128 notes with 41 extras. The new run matched 124 with eight extras. Some remaining extras come from music titles next to tasting notes.

On December 12 we ran 35 new requests with 1,300 questions, then replayed the saved note probabilities and accepted location strings through the final validation rules. Raising the note threshold from 50% to 65% removed one extra and kept every match in that run. The location check rejects headings and separates comma-delimited countries from regions. We tuned on these pages, so these scores measure this development set. Performance on other roasters remains unmeasured.

## Running it

Run these commands at the repository root.

- `bun run eval:jev` scores the saved run offline.
- `bun run eval:jev --verify` checks the input digests before scoring offline. It reads the sibling project's eval/pages.json by default. Set `JEV_EVAL_PAGES` to use another copy.
- `bun run eval:jev --live` uses a local `TYPESAFE_API_KEY` and the verified snapshots. It makes 35 billable calls in sequence and replaces the saved run only after scoring succeeds. It does not use Convex, Firecrawl or the live catalog. Rebuild the web app to publish new results.
