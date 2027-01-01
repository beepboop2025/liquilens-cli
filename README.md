# liquilens: the terminal

The LiquiLens research boards as a live terminal dashboard, in the spirit of
Claude Code / htop. Zero keys required: it reads the same public, no-auth
endpoints that power the web board, and keeps working offline from a cached
snapshot.

Need this on your own counterparty or borrower book? A fixed-scope,
self-hosted proof pilot is available at
[liquilens.in/pilot](https://liquilens.in/pilot/).

The same command also answers `liquilens lens <name, key or id>`: where
each product in the family (LiquiLens, Seiche, Undertow, Palimpsest) holds
data about one institution, place, instrument or event. See
[The ontology lens](#the-ontology-lens).

## See it on one bank

```bash
npx liquilens sample
```

![The sample in a terminal: nine lines from world markets to one bank's loans, 26 years wide, with the pointer on 2015-16](docs/sample.png)

One co-operative bank under everything that reaches it: world markets, India's
money, its district's weather and its own accounts, 26 years on one clock.
Arrow keys move the pointer, space plays the years, and 1 to 8 jump to a year
with a story. `--year 2008-09` opens on a year, `--plain` prints it once
without colour, and `--json` prints the file behind it.

It reads one small file from [liquilens.in/sample](https://liquilens.in/sample/),
where the full version lives with its tests, sources and dates. Heights are
rounded to eight steps and years are told in words, so it shows the shape of
the record and never a score. Without a connection it shows the last copy it
kept and says so.

## The boards

Layout of the India board while review tiers are paused (values elided):

```
◆ LIQUILENS · Failure Radar · IN/US (t to switch)
market regime ... (log-SR ..., last change ...) · <regime date>
review tiers paused since 2026-11-03: tiers paused, research only; no grade, band or colour is shown and PDs are research only

  INSTITUTION                     TYPE  SCORE PD 12M* Δ PD      FUNDING
❯ ...
```

Two boards, one command:

- **IN** covers Indian banks, SFBs, NBFCs and MFIs. The public summary shows
  the score, 12/24/36-month research probabilities, funding index and RBI zone.
  Detail depends on what the API serves. Grades require published review
  tiers. Risk bands also require the underlying inputs.
- **US** (the riskiest tail of 1,000+ FDIC-scored banks, undertow engine):
  within-quarter percentile score, noncurrent assets, uninsured/brokered
  deposits, CRE concentration, NDFI-to-tier-1.

## Install

Run once without keeping an install:

```bash
npx liquilens
```

Or keep the command on your PATH:

```bash
npm install --global liquilens
liquilens               # India board
liquilens --region us   # US board
liquilens --record      # evidence status and eligibility, all markets
liquilens lens "IDBI Bank Ltd"   # where each product holds data about it
liquilens verify ./mfi_watchlist.jsonl   # re-check a published ledger's hash chain
```

From a source checkout:

```bash
npm ci
npm link
liquilens
```

## Modes

- **Interactive TUI** (default in a terminal): live board, auto-refreshes
  every 5 minutes, adapts to any terminal size (scrolling viewport on short
  terminals, adaptive columns on narrow ones), `t` switches region.
- **`--plain`** (automatic when piped): one-shot ANSI-free table, safe for
  scripts, cron mails, CI logs.
- **`--json`**: one-shot machine-readable dump of rows, regime and
  `tier_publication`. India rows carry `risk_band` only while review tiers
  are published; US rows always carry their rank band.
- **`--record`**: one-shot historical-evidence ledger for India, the US, and
  Europe. It prints each market's construction/case-file status plus
  `validated_backtest_eligible` and `real_money_eligible`; add `--json` to
  preserve the served `/api/evidence/markets` payload exactly. It cannot be
  combined with `--region` or `--fail-on`.
- **`sample`**: one bank under everything that reaches it, played on one
  clock; see [See it on one bank](#see-it-on-one-bank).
- **`lens <query>`**: one-shot ontology lens for one name, key or id; see
  [The ontology lens](#the-ontology-lens). `--json` prints the payload the
  API served, unchanged.
- **`--fail-on amber|red`**: alerting for cron/CI. Exits 3 when any Indian
  institution is at/above the band, 0 when all are below it, and 4 when the
  tiers are paused, the board lacks the detailed inputs for a comparison, or
  only a saved board could be read. A breach on a saved board still exits 3.
  On the US board, scores are within-quarter percentile ranks,
  a relative leaderboard, so an absolute threshold would always fire.

```bash
# cron: mail me the board when something turns red, and say so when the
# check could not run (4 = tiers paused or the live API gave no board, 1 = no data)
liquilens --fail-on red > /tmp/board.txt
case $? in
  0) ;;
  3) mail -s "LiquiLens RED" me@x < /tmp/board.txt ;;
  *) mail -s "LiquiLens check not evaluated" me@x < /tmp/board.txt ;;
esac

# audit the historical-evidence boundary without opening the web app
liquilens --record
liquilens --record --json | jq '.markets[] | {name, historical_evidence}'
```

## While India review tiers are paused

Since 2026-11-03 the API has paused India review tiers. The reason, in the
API's own words, is in the `tier_publication` object it serves. While the
pause holds:

- the board shows no grade, band or row colour, and the PD columns are
  marked research only;
- `--json` rows carry no `risk_band`, and the top-level `tier_publication`
  object states the pause;
- `--fail-on` exits 4 ("not evaluated") rather than 0 or 3. A paused board
  is not a calm board, so the CLI never reports a pass it could not check.

The CLI reads this from `tier_publication.state` alone. Anything other than
`published`, including a missing field or an older cached board, is treated
as paused.

## The ontology lens

```bash
liquilens lens "IDBI Bank Ltd"                   # a name
liquilens lens "$CIN"                            # any key: a CIN, LEI, ISIN, CUSIP or slug
liquilens lens inst:in/rbi/idbi-bank-limited --view timeline   # a canonical id
liquilens lens "IDBI Bank Ltd" --as-of 2020-01-01 --json
```

`lens` resolves the query on the LiquiLens ontology, then reads that
object's context: its identity, public keys, a sample of its links, the
events that concern it, and one coverage entry for every product read that
serves data about it, the most specific first, each with its MCP tool and
exact arguments, its REST URL or its site page. `--view` adds one bounded
read model (`relationships`, `timeline`, `provenance` or `neighbourhood`);
`--as-of` reads the name and the view on that date.

Layout (values elided):

```
LIQUILENS · ONTOLOGY CONTEXT
Identity and routing only. A coverage entry names a read that serves data about this object; ...

IDENTITY
  <label>
  id: inst:in/rbi/<name>
  kind: inst · jurisdiction: IN · authority: rbi
  resolved from "<query>" by <rule>

KEYS
  <key space>: <key>

LINKS · <n> in all (<link kind> <n>)
  out supervised_by source:in/self/reserve-bank-of-india (Reserve Bank of India)

EVENTS
  <date> event:in/...
    <event label>

COVERAGE · most specific first
  1. <product> · <topic>
     mcp: <tool> {<exact arguments>} on <MCP server>
     rest: <URL>
     site: <URL>

source: https://api.liquilens.in/api/experimental/v1/ontology/objects/<id>/context?view=summary
```

The lens is identity and routing, never evidence: a coverage entry says
that a product serves data about the object and how to ask for it, not
what the data says, how fresh it is, or any score, and the product that
answers owns its answer. An ambiguous name prints its candidate ids and
picks none; an unknown name says nothing was guessed. When the API trims
an answer to fit its size budget or withholds depth from a keyless caller,
the lens says so at the top, before any section, so a partial answer never
reads as a complete one. No coverage entry means no product read is routed
for the object, which says nothing about the object itself.

`lens` is never cached: a lookup the API cannot answer exits 1. It exits 0
for every answer, including ambiguous and unknown names; with `--json`,
check `status` (`resolved`, `ambiguous` or `not_found`). The JSON is the
context (`liquilens.ontology-context.v1`) when the query resolved, else the
resolve answer (`liquilens.ontology-service.v1`).

**Resolved is not registered.** `resolved` only says that the name is
known. A lender whose registration RBI has cancelled resolves too. To see
whether RBI lists a company, or whether its registration has ended, use the
[lender check](https://liquilens.in/lender-check/).

## Checking a published ledger

```bash
liquilens verify ./mfi_watchlist.jsonl                       # a copy you downloaded
liquilens verify https://<host>/<path>/mfi_watchlist.jsonl --json
E2B_API_KEY=... liquilens verify https://<host>/<path>/mfi_watchlist.jsonl --sandbox
```

`verify` re-checks the hash chain of an as-published ledger: one
`{day, payload, prev_hash, hash}` record per line, each hash a SHA-256 over
the record's day, payload and predecessor, chained from 64 zeros. It reports
the first record that was altered, reordered, dropped or repeated, and a
SHA-256 receipt of the exact bytes it read. It re-serialises records exactly
as the Python publisher does (sorted keys, `\uXXXX` escapes, Python float
text, `NaN` and `Infinity` kept), so a valid ledger never fails on formatting.

It checks the chain only. Operator signatures and OpenTimestamps anchors are
not checked, and an intact chain says nothing about whether the figures in it
are right. The CLI ships no ledger URL: pass the address the publisher states.

`--sandbox` re-reads the URL and re-runs the check in a fresh
[E2B](https://e2b.dev) sandbox, using the same pattern as the shared LiquiLens
sandbox core: a short Python program with its parameters bound in as JSON,
the SHA-256 of that exact program in the result, outbound traffic limited to
the URL's host, no packages, and the sandbox killed on every path. It needs
`E2B_API_KEY` (read from the environment only, never written anywhere and
never passed to the program) and the E2B SDK installed next to liquilens:

```bash
npm install --global liquilens @e2b/code-interpreter@2.9.1
```

Without `E2B_API_KEY`, `--sandbox` says so on stderr and checks on this
machine; `--json` then shows `"executed_in": "local-node"`. Both paths print
the same run envelope (`financial-evidence.e2b-run.v1`): job, program SHA-256,
parameters, hosts, where it ran, both clocks, the verdict and the receipt.
A sandbox run reads `https://` only; a local file is checked without
`--sandbox`.

## Data files

Want the tables themselves? Five of them are for sale as ready files, in Excel and CSV. Each one costs US$99 once
(Rs 4,900 plus GST in India), and all five cost US$299 (Rs 14,900 plus GST). There's no subscription.

| File | What's in it |
|---|---|
| [US bank failures](https://liquilens.in/datasets/us-bank-failures/) | Every failure since 1934, and the yearly figures the failed banks filed since 1984 |
| [Indian bank accounts](https://liquilens.in/datasets/india-bank-accounts/) | Yearly accounts of India's banks since 2014, with the figures that were corrected later |
| [Cards in India](https://liquilens.in/datasets/india-card-payments/) | Cards and card payments by bank and month, since March 2022 |
| [US Treasury auctions](https://liquilens.in/datasets/us-treasury-auctions/) | Every auction since 1979, with what each kind of buyer took since 2000 |
| [US ETFs and their trading firms](https://liquilens.in/datasets/us-etf-dependence/) | How many firms create and redeem each ETF's shares, and how much the largest one does |

Twelve rows of each file, every column and all sources are on its page, free and without an account. A file is for one
person, who may publish findings and charts from it with a credit. Use in a product needs a [written licence](https://liquilens.in/datasets/).

## Keys

| key | action |
| --- | --- |
| ↑/↓ or j/k | move selection |
| ⏎ | toggle institution detail |
| t | switch region (IN ↔ US) |
| s | cycle sort (IN: risk/movement/score/name · US: risk/noncurrent/uninsured/assets/name) |
| / | incremental filter (IN: name/slug/type · US: bank/state/FDIC cert) |
| r | refresh now |
| esc | close detail / clear filter |
| q | quit |

## Reliability

- **Retries**: 3 attempts with backoff on network errors, 429s and 5xx.
- **Offline cache**: every good board is snapshotted per region (atomic write,
  XDG cache dir; `%LOCALAPPDATA%` on Windows). If the API is unreachable, or
  answers with something that holds no board, you get the cached board under an
  offline banner that states its age, and the cached board is kept.
  Exit 1 only when there is no data at all.
- **Networks**: IPv4-first DNS plus undici `autoSelectFamily` (fast Happy
  Eyeballs), so it works on IPv6-blackholed *and* IPv6-only networks. `HTTPS_PROXY`
  / `HTTP_PROXY` / `NO_PROXY` are honored.
- **Partial failure**: if only the market-regime endpoint fails, the board
  still renders with a "regime unavailable" note.
- **Tests + CI**: pure logic (columns, sorting, filtering, viewport, risk
  bands, review-tier pause, sparkline, US formatting, cache) and the ontology
  lens (with fetch stubbed, plus the real command against a loopback stub
  API) are unit-tested (`npm test`);
  CI runs build + tests + live smokes on Node
  18/20/22.

## Privacy

The CLI sends no cookies, device identifiers, installation IDs, or command
analytics. API requests carry the aggregate product-surface label `cli` so the
service can count successful board reads. Arguments, filters, cache contents,
and machine details are never sent as analytics. `lens` sends the name, key
or id you look up to the API, because that text is the lookup itself; the CLI
keeps no copy. `sample` asks the website for one public file and sends nothing
else.

## Exit codes

0 ok · 1 no data (API down, no cache) · 2 bad usage · 3 `--fail-on` breached ·
4 `--fail-on` could not evaluate the board (tiers paused, detailed inputs
unavailable, or the live API gave no board)

`lens`: 0 answered (resolved, ambiguous or not found) · 1 the API could not
answer (unreachable, an HTTP error, or an API release without the context
route) · 2 bad usage

`verify`: 0 chain intact · 1 could not read the ledger or run the check ·
2 bad usage · 3 chain broken

## Config

- `--api <url>` or `LIQUILENS_API`: API host (default
  `https://api.liquilens.in`), e.g. a local backend on `:8000`.
- `LIQUILENS_SITE`: website that serves the sample's file (default
  `https://liquilens.in`).
- `HTTPS_PROXY`: standard CONNECT proxy, honored by all requests.
- `E2B_API_KEY`: enables `verify --sandbox`. Read from the environment only.

## Where things live

- `src/api.ts`: typed fetchers, retry/backoff, proxy + Happy-Eyeballs dialing,
  and `lookupContext` for the ontology lens.
- `src/cache.ts`: per-region last-good-snapshot cache.
- `src/format.ts`: pure layout/sort/filter/viewport/sparkline logic (tested).
- `src/riskBands.ts`: the row-colour policies and the review-tier pause
  check. India = absolute thresholds (domain judgment, tune here). US = rank-within-board (percentile scores
  drift across quarters, ranks don't).
- `src/plain.ts`: `--plain` / `--json` renderers + `--fail-on` band logic, and
  the lens renderers (`renderLens`, `renderLensJson`).
- `src/verify.ts`: the ledger chain check, with Python-identical JSON
  re-serialisation (tested against ledgers written by Python).
- `src/sandbox.ts`: the E2B job (program, egress allowlist, run envelope).
  `src/verifyRun.ts`: chooses the sandbox or this machine for `verify`.
- `src/instrument.ts`: the sample's file, its checks and its plain renderer.
- `src/App.tsx`: the Ink UI. `src/SampleApp.tsx`: the sample's. `src/cli.tsx`:
  entry point + arg parsing.
