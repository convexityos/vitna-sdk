# vitna-web

Official zero-dependency JavaScript/TypeScript SDK for Vitna: Web APIs, Search,
Unblocker, keyless signed Witness AI intelligence (`vitna.ai/api/v1`), and
drop-in agent framework tool adapters (`vitna-web/tools` for Vercel AI SDK,
OpenAI / Agents SDK, Anthropic Tool Use, and MCP). It uses only `fetch` and web
streams (Node 18.17+, Deno, Bun, Cloudflare Workers) and is licensed Apache-2.0.

## Start

Use one unified platform key (`VITNA_KEY=vitna_key_...`) across Web APIs, Search,
and Unblocker, plus keyless access to Vitna's signed Witness pricing record:

```js
import { createVitna } from "vitna-web";

const vitna = createVitna({ apiKey: process.env.VITNA_KEY });

const page = await vitna.web.scrape("https://example.com/docs", { format: "markdown", render: "auto" });
const hits = await vitna.search.search("vitna runtime", { maxResults: 5 });
const markets = await vitna.intelligence.markets(); // keyless, signed Witness record
console.log(page.title, hits.results.length, Object.keys(markets));
```

Individual clients (`Vitna`, `VitnaSearch`, `VitnaUnblocker`, `VitnaIntelligence`,
`VitnaAccount`) remain exported directly. `Vitna` reads `VITNA_WEB_KEY` or
`VITNA_KEY` by default, `VitnaSearch` reads `VITNA_SEARCH_KEY` or `VITNA_KEY`,
and `VitnaUnblocker` reads `VITNA_UNBLOCK_KEY` or `VITNA_KEY`. Every option is
strictly typed in `index.d.mts`, matching the
[Web API reference](https://vitna.ai/docs/web/overview).

## Agent framework tools (`vitna-web/tools`)

Zero-dependency tool definitions and a safe `executeToolCall` dispatcher for
Vercel AI SDK, OpenAI / Agents SDK, Anthropic Tool Use, and MCP:

```js
import {
  createVitnaTools,
  toVercelAITools,
  toOpenAITools,
  toAnthropicTools,
  executeToolCall,
} from "vitna-web/tools";

const tools = createVitnaTools({ apiKey: process.env.VITNA_KEY });

// Vercel AI SDK (v4/v5)
const vercelTools = toVercelAITools(tools);

// OpenAI Chat Completions / Agents SDK
const openaiTools = toOpenAITools(tools);

// Anthropic Messages API
const anthropicTools = toAnthropicTools(tools);

// Safe tool execution inside any agent loop
const result = await executeToolCall(tools, "vitna_market_prices", { componentClass: "model", provider: "openai" });
```

## Local mode (`vitna-local serve`)

Point `baseUrl` at a local [Vitna Local](https://github.com/convexityos/vitna-local)
server (`vitna-local serve`) to run `scrape`, `read`, `batch`, `map`, `crawl`,
`extract`, and `diff` on your own machine with no API key required on loopback:

```js
import { Vitna } from "vitna-web";

const local = new Vitna({ baseUrl: "http://127.0.0.1:8790" });
const page = await local.scrape("https://example.com", { render: "auto", redact: true });
```

## What it covers

| Method | Route |
|---|---|
| `scrape(url, options)`, `read(url, options)` | `POST /v1/scrape`, `POST /v1/read` |
| `search(query, options)` | `POST /v1/search` |
| `map(url, options)` | `POST /v1/map` |
| `crawl(url, options, wait)`, `startCrawl(url, options)` | `POST /v1/crawl`, then the job |
| `extract(options)`, `startExtract(options)` | `POST /v1/extract` |
| `research(query, options)`, `startResearch`, `researchStream` | `POST /v1/research` |
| `screenshot`, `pdf`, `documents`, `product`, `company`, `careers` | their routes |
| `ir(url, options)`, `parse(options)`, `verify(claim, options)` | `POST /v1/ir`, `/v1/parse`, `/v1/verify` |
| `diff(options)`, `entity(domain, options)`, `grid(options)`, `startGrid` | `POST /v1/diff`, `/v1/entity`, `/v1/grid` |
| `catalog(url, options)`, `startCatalog` | `POST /v1/catalog` |
| `job(id)`, `cancelJob(id)`, `waitForJob(id)`, `crawlPages(id)` | `GET` and `DELETE /v1/jobs/:id` |
| `monitors.*`, `recipes.*`, `datasets.*`, `published.*`, `sources.*`, `firehose.*` (`read`, `events`, `backfill`) | their routes |
| `browserConnection(options)` | authenticated WebSocket URL and headers for `GET /v1/browser` (CDP) |
| `clearSession(session)`, `status()`, `usage()` | `DELETE /v1/sessions/:id`, `GET /v1/status`, `GET /v1/usage` |
| `request(method, path, options)` | any other route under `/v1/` |

The account routes take the account owner's token rather than an API key, so
they have their own class: `new VitnaAccount({ ownerToken })` with `account()`,
`keys.list()`, `keys.create()`, `keys.revoke(id)`, `keys.rotate(id)`,
`rotateOwnerToken()` and `invoice("2026-10")`, and
`VitnaAccount.activate({ activationToken })` to open an account.

## Crawls and other jobs

`crawl` starts a crawl and waits for it; `startCrawl` returns the job at once.

```js
const job = await vitna.crawl("https://example.com/docs/", { maxPages: 50, includePaths: ["/docs/"] });
for (const page of job.pages) console.log(page.url, page.title);
```

`waitForJob(id)` waits on any job: a crawl, or extraction, research, a
catalog or a backfill started with `startExtract`, `startResearch`,
`startCatalog` or `firehose.backfill`. It polls every five seconds by default,
since each poll counts against the key's per-minute limit, and gives up after
15 minutes (`job_wait_timeout`). `crawlPages(id)` walks a large crawl's pages a
hundred at a time.

## Browser CDP sessions

`browserConnection(options)` validates options locally and returns `{ url, headers }`
for Playwright (`chromium.connectOverCDP`) or Puppeteer (`puppeteer.connect`)
against `GET /v1/browser`. Supported options are `country`, `network`,
`session`, `persist` (requires `session`), `language`, and `timezone`.

```js
import { chromium } from "playwright";
import { Vitna } from "vitna-web";

const vitna = new Vitna();
const { url, headers } = vitna.browserConnection({
  country: "DE",
  session: "checkout-01",
  persist: true,
  language: "de-DE",
  timezone: "Europe/Berlin",
});

const browser = await chromium.connectOverCDP(url, { headers });
const context = browser.contexts()[0] ?? (await browser.newContext());
const page = await context.newPage();
await page.goto("https://example.com/");
await browser.close();

// Clear persisted cookies when done:
await vitna.clearSession("checkout-01");
```

## Errors and retries

A failed request throws a `VitnaError` with the API's own `code`, the HTTP
`status`, `requestId`, `retryAfter` (parsed from delta-seconds or RFC 9110
HTTP-date `Retry-After` headers, or `null` when omitted), and
`upstreamStatusCode` when the API reports a target site's HTTP status
(`targetStatus` on Web API, `statusCode` on Unblocker). A malformed 2xx JSON
body throws `VitnaError` with `code: "invalid_response"`. A browser action
that failed names its step in `action`:

```js
import { VitnaError } from "vitna-web";

try {
  await vitna.scrape("https://example.com/", { actions: [{ type: "click", selector: "#accept" }] });
} catch (error) {
  if (error instanceof VitnaError) {
    console.log(error.code, error.status, error.upstreamStatusCode, error.action, error.retryAfter, error.requestId);
  }
}
```

A `429` is retried after its `Retry-After`, because the API refused it before
doing any work. A `GET` or `DELETE` is also retried after a network failure or
a `502`, `503` or `504`. A `POST` is never retried otherwise: it may already
have read, and counted, pages. `maxRetries` (default 2) bounds both, and
`timeoutMs` (default 120,000) bounds each request; every method also takes a
`signal`.

## Research as it happens

```js
for await (const { event, data } of vitna.researchStream("Who supplies the A18 chip's packaging?")) {
  console.log(event, data);
}
```

## Vitna Search

`VitnaSearch` calls Search at `https://search.vitna.ai`. It takes a Search key
or the org's platform key: `apiKey` defaults to `VITNA_SEARCH_KEY`, then
`VITNA_KEY`. Retries, deadlines and `VitnaError` work as above.

| Method | Route |
|---|---|
| `search(query, options)` | `POST /v1/search`, with `contents` for stored text and highlights |
| `similar(url, options)` | `POST /v1/similar` |
| `extract(url, options)` | `POST /v1/extract` |
| `contents(urls, options)` | `POST /v1/contents` (1–20 URLs with stored text, `highlights`, `excerpts`, `summary`, and optional `livecrawl`) |
| `research(query, options)` | `POST /v1/research` |
| `job(id)` | `GET /v1/search/jobs/:id` |
| `serp(query, options)`, `serpBing(query, options)`, `serpUrl(url, options)` | `POST /v1/serp`, `POST /v1/serp/bing`, `POST /request` |
| `startSerpCollection`, `serpJob(id)`, `cancelSerpJob(id)`, `waitForSerpJob(id)` | `/v1/serp/jobs` |
| `status()` | `GET /v1/status` |
| `answer(question, options)` | research, then your own model endpoint |
| `request(method, path, options)` | any other route under `/v1/` |

## Vitna Unblocker

`VitnaUnblocker` calls Unblocker at `https://unblock.vitna.ai`. It takes an
Unblocker key or the org's platform key: `apiKey` defaults to
`VITNA_UNBLOCK_KEY`, then `VITNA_KEY`.

| Method | Route |
|---|---|
| `unblock(url, options)` | `POST /v1/unblock`, with `render` (`true`, `false`, or `"auto"`), `output` (`json`, `html`, or `text`), `allowFormPost`, `persistSession`, browser controls, and actions |
| `clearSession(session)` | `DELETE /v1/sessions/:session` |
| `status()` | `GET /v1/status`, including rolling 5m SLO telemetry and `warmPool` stats |
| `request(method, path, options)` | any other route under `/v1/` |

```js
import { VitnaUnblocker } from "vitna-web";

const unblocker = new VitnaUnblocker(); // reads VITNA_UNBLOCK_KEY, then VITNA_KEY
const result = await unblocker.unblock("https://example.com/", {
  render: "auto",
  country: "US",
  waitFor: "main",
});
console.log(result.title, result.meta.rendered, result.meta.challenge);
```

## Grounded answers

`answer()` has your own model write an answer from Search's verbatim passages
alone, then checks every sentence against the passages it cites. Only the
sentences they support come back as the answer.

```js
import { VitnaSearch } from "vitna-web";

const search = new VitnaSearch();
const result = await search.answer("When were the Galilean moons discovered?", {
  model: { url: "http://127.0.0.1:8787/v1/chat/completions" },
  plan: true,
});
console.log(result.answer);
for (const segment of result.segments) if (!segment.supported) console.log("left out:", segment.text, segment.reasons);
```

It runs four steps:

1. With `plan`, the `vitna/search-plan` lane writes up to three more queries
   as JSON. A reply that is not that JSON leaves the question alone.
2. Search's `/v1/research` quotes indexed pages for each query, with offsets
   in code points into the stored text. The quotes are merged into `evidence`,
   ids renumbered `c1`, `c2` and so on, up to 24 passages.
3. The `vitna/search-answer` lane writes from those passages alone, ending
   each sentence with the ids it rests on, or replies `INSUFFICIENT_EVIDENCE`.
   It is not called when nothing was quoted.
4. `verifyAnswer` checks each sentence. A claim must cite passages that
   exist, the numbers, names and quoted words it states must appear in them,
   and enough of its content words must too (`GROUNDING_MIN_OVERLAP`).
   Headings, lead-ins and a short closing make no claim and need no citation.
   `answer` holds the supported text, Markdown headings and list prefixes
   kept, or null when no claim was supported. `segments` keeps everything the
   model wrote, with `supported`, its `reasons` and the failing token for
   each. `coverage.abstained` tells a model that replied
   `INSUFFICIENT_EVIDENCE` from one whose claims were all refused.

The model calls go to `model.url`, with `model.apiKey` as a bearer token when
given. That is your vitna-runtime, or any OpenAI-compatible endpoint. Search
receives the question and any planned queries, as it does for any search. It
never receives the prompt, the passages you pass on, or the model's reply.
The cost is your provider's, and `generation.usage` totals what the endpoint
reported.

On a vitna-runtime, `vitna/search-plan` and `vitna/search-answer` are lanes in
your org's signed [routing policy](../../docs/routing/policy.md), like any
other workload's. Name other lanes with `model.plan` and `model.answer`, or a
provider's own model names on another endpoint.

`verifyAnswer(evidence, text)` is exported too, to check an answer written
elsewhere against a research response or an answer's `evidence`.

## Keystroke speculation (0.5-second agent)

`speculateDocs` and `SpeculationCache` run entry selection, source routing and
Switchyard tier selection in process on debounced typing pauses (180 to 250 ms),
so context blocks are staged before the reader presses `Enter`.

```js
import { SpeculationCache, synthesizeGroundedAnswer } from "vitna-web";

const cache = new SpeculationCache();

// On a 200 ms typing pause: < 1 ms in process, $0.00000 cost, 0 keystrokes sent externally
cache.speculate(index, "How do I verify an Ed25519 attestation");

// On Enter: 0 ms retrieval waterfall when the prefix staged the same entries
const resolved = cache.resolveAtSubmit(index, "How do I verify an Ed25519 attestation root?");
const grounded = synthesizeGroundedAnswer(resolved.prepared.question, resolved.prepared, pagesByHref);
console.log(resolved.waterfallAtSubmitMs, resolved.prepared.route.model, grounded.citations);
```

When two entries split the probability mass on a comparison question, both
entries are staged; when `none_of_these` leads, retrieval is skipped rather
than hallucinated from unrelated prose.

