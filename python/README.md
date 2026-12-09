# vitna-web for Python

Official zero-dependency Python SDK for Vitna: Web APIs, Search, Unblocker,
keyless signed Witness AI intelligence (`vitna.ai/api/v1`), and drop-in agent
framework tool adapters (`vitna_web.tools` for OpenAI, Anthropic, MCP,
LangChain, and CrewAI). Uses only the Python standard library (Python 3.9+) and
is licensed Apache-2.0.

```bash
pip install ./sdk/python
```

## Start

Use one unified platform key (`VITNA_KEY=vitna_key_...`) across Web APIs, Search,
and Unblocker, plus keyless access to Vitna's signed Witness pricing record:

```python
from vitna_web import create_vitna

vitna = create_vitna()  # reads VITNA_KEY (or per-service VITNA_*_KEY)

page = vitna.web.scrape("https://example.com/docs", format="markdown", render="auto", max_characters=50_000)
hits = vitna.search.search("vitna runtime", max_results=5)
markets = vitna.intelligence.markets()  # keyless, signed Witness record
print(page["title"], len(hits["results"]), len(markets))
```

## Agent framework tools (`vitna_web.tools`)

Zero-dependency tool adapters for OpenAI, Anthropic, MCP, LangChain, and CrewAI:

```python
from vitna_web import (
    create_vitna_tools,
    to_openai_tools,
    to_anthropic_tools,
    as_langchain_tools,
    as_crewai_tools,
    execute_tool_call,
)

tools = create_vitna_tools()  # uses VITNA_KEY + keyless intelligence
openai_tools = to_openai_tools(tools)
anthropic_tools = to_anthropic_tools(tools)
# Optional framework wrappers (require langchain-core / crewai only when called):
# lc_tools = as_langchain_tools(tools)
# crew_tools = as_crewai_tools(tools)
result = execute_tool_call(tools, "vitna_market_prices", {"componentClass": "model", "provider": "openai"})
```

Every option a route accepts (including `render="auto"`, `max_concurrency`,
`delay_ms`, `path_match`, `crawl_entire_domain`, `respect_robots_txt`,
`allow_form_post=True`, and `persist_session=True`) can be passed as a keyword
in snake case, as a dictionary with the API's own names, or both:

```python
vitna.scrape("https://example.com/", {"waitFor": "main"}, max_characters=5_000)
```

## Local mode (`vitna-local serve`)

Point `base_url` at a local [Vitna Local](https://github.com/convexityos/vitna-local)
server (`vitna-local serve`) to run `scrape`, `read`, `batch_scrape`, `map`,
`crawl`, `extract`, and `diff` locally with no API key required on loopback:

```python
from vitna_web import Vitna

local = Vitna(base_url="http://127.0.0.1:8790")
page = local.scrape("https://example.com", render="auto", redact=True)
```

An option the route does not accept raises `TypeError` before any request is
sent. The options and results are `TypedDict`s in `vitna_web.types`, under the
same names as in the [Web API reference](https://vitna.ai/docs/web/overview).

## What it covers

| Method | Route |
|---|---|
| `scrape(url)`, `read(url)` | `POST /v1/scrape`, `POST /v1/read` |
| `search(query)` | `POST /v1/search` |
| `map(url)` | `POST /v1/map` |
| `crawl(url)`, `start_crawl(url)` | `POST /v1/crawl`, then the job |
| `extract()`, `start_extract()` | `POST /v1/extract` |
| `research(query)`, `start_research`, `research_stream` | `POST /v1/research` |
| `screenshot`, `pdf`, `documents`, `product`, `company`, `careers` | their routes |
| `ir(url)`, `parse()`, `verify(claim)`, `diff()`, `entity(domain)`, `grid()`, `start_grid()` | `POST /v1/ir`, `/v1/parse`, `/v1/verify`, `/v1/diff`, `/v1/entity`, `/v1/grid` |
| `catalog(url)`, `start_catalog` | `POST /v1/catalog` |
| `job(id)`, `cancel_job(id)`, `wait_for_job(id)`, `crawl_pages(id)` | `GET` and `DELETE /v1/jobs/:id` |
| `monitors`, `recipes`, `datasets`, `published`, `sources`, `firehose` (`read`, `events`, `backfill`) | their routes |
| `browser_connection(...)` | authenticated WebSocket URL and headers for `GET /v1/browser` (CDP) |
| `clear_session(session)`, `status()`, `usage()` | `DELETE /v1/sessions/:id`, `GET /v1/status`, `GET /v1/usage` |
| `request(method, path)` | any other route under `/v1/` |

The account routes take the account owner's token rather than an API key, so
they have their own class: `VitnaAccount(owner_token)` with `account()`,
`keys.list()`, `keys.create()`, `keys.revoke(id)`, `keys.rotate(id)`,
`rotate_owner_token()` and `invoice("2026-10")`, and
`VitnaAccount.activate(activation_token)` to open an account.

## Crawls and other jobs

`crawl` starts a crawl and waits for it; `start_crawl` returns the job at once.

```python
job = vitna.crawl("https://example.com/docs/", max_pages=50, include_paths=["/docs/"])
for page in job["pages"]:
    print(page["url"], page["title"])
```

`wait_for_job(id)` waits on any job: a crawl, or extraction, research, a
catalog or a backfill started with `start_extract`, `start_research`,
`start_catalog` or `firehose.backfill`. It polls every five seconds by default,
since each poll counts against the key's per-minute limit, and gives up after
15 minutes (`job_wait_timeout`). `crawl_pages(id)` walks a large crawl's pages a
hundred at a time.

## Browser CDP sessions

`browser_connection(...)` validates options locally and returns
`{"url": ..., "headers": ...}` for Playwright (`connect_over_cdp`) against
`GET /v1/browser`. Supported options are `country`, `network`, `session`,
`persist` (requires `session`), `language`, and `timezone`:

```python
from playwright.sync_api import sync_playwright
from vitna_web import Vitna

vitna = Vitna()
conn = vitna.browser_connection(
    country="DE",
    session="checkout-01",
    persist=True,
    language="de-DE",
    timezone="Europe/Berlin",
)

with sync_playwright() as p:
    browser = p.chromium.connect_over_cdp(conn["url"], headers=conn["headers"])
    context = browser.contexts[0] if browser.contexts else browser.new_context()
    page = context.new_page()
    page.goto("https://example.com/")
    browser.close()

# Clear persisted cookies when done:
vitna.clear_session("checkout-01")
```

## Errors and retries

A failed request raises `VitnaError` with the API's own `code`, the HTTP
`status`, `request_id`, `retry_after` (parsed from delta-seconds or RFC 9110
HTTP-date `Retry-After` headers, or `None` when omitted), and
`upstream_status_code` when the API reports a target site's HTTP status
(`targetStatus` on Web API, `statusCode` on Unblocker). A malformed 2xx JSON
body raises `VitnaError` with `code="invalid_response"`. A browser action that
failed names its step in `action`:

```python
from vitna_web import VitnaError

try:
    vitna.scrape("https://example.com/", actions=[{"type": "click", "selector": "#accept"}])
except VitnaError as error:
    print(error.code, error.status, error.upstream_status_code, error.action, error.retry_after, error.request_id)
```

A `429` is retried after its `Retry-After`, because the API refused it before
doing any work. A `GET` or `DELETE` is also retried after a network failure or
a `502`, `503` or `504`. A `POST` is never retried otherwise: it may already
have read, and counted, pages. `max_retries` (default 2) bounds both, and
`timeout` (default 120 seconds) bounds each wait on the network; any method
also takes `request_timeout` for one call.

## Research as it happens

```python
for event in vitna.research_stream("Who supplies the A18 chip's packaging?"):
    print(event["event"], event["data"])
```

## Vitna Search and grounded answers

`VitnaSearch` connects to `https://search.vitna.ai` using `VITNA_SEARCH_KEY` (or
`VITNA_KEY`). It wraps native index search (`search`), index catalog listing
(`indexes`), vector similarity (`similar`), stored extraction (`extract`),
verbatim research (`research`), live Google and Bing SERP (`serp`, `serp_bing`,
`serp_url`), multi-page SERP collection (`start_serp_collection`, `serp_job`,
`cancel_serp_job`, `wait_for_serp_job`), and deterministic grounded answering
(`answer`):

```python
from vitna_web import VitnaSearch, verify_answer

search = VitnaSearch()  # reads VITNA_SEARCH_KEY, then VITNA_KEY

serp = search.serp(
    "sqlite wal mode",
    engine="google",
    location="New York,New York,United States",
    time_range="year",
    max_results=5,
)
similar = search.similar(serp["organic"][0]["link"], max_results=3)

grounded = search.answer(
    "How many moons does Jupiter have, and who discovered the largest ones?",
    model={"url": "http://127.0.0.1:8787/v1/chat/completions"},
    plan=True,
)
print(grounded["answer"], grounded["coverage"])
```

`verify_answer(evidence, answer)` runs the same zero-dependency deterministic
grounding check locally on any `/v1/research` pack.

## Vitna Unblocker

`VitnaUnblocker` connects to `https://unblock.vitna.ai` using
`VITNA_UNBLOCK_KEY` (or `VITNA_KEY`) for adaptive direct/browser rendering
(`render="auto"`), bounded form POSTs during actions (`allow_form_post=True`),
challenge classification, persistent browser sessions (`persist_session=True`,
`clear_session(session)`), and `status()` with rolling 5m SLO telemetry and
`warmPool` stats:

```python
from vitna_web import VitnaUnblocker

unblocker = VitnaUnblocker()  # reads VITNA_UNBLOCK_KEY, then VITNA_KEY

result = unblocker.unblock(
    "https://example.com/",
    render="auto",
    wait_for="main",
    network="auto",
)
print(result["title"], result["meta"]["rendered"], result["meta"]["challenge"])
status = unblocker.status()
print(status["slo"], status.get("warmPool"))
```


