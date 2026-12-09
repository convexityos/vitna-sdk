# Vitna SDKs & MCP Manifest (`vitna-web`)

[![CI](https://github.com/convexityos/vitna-sdk/actions/workflows/ci.yml/badge.svg)](https://github.com/convexityos/vitna-sdk/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/convexityos/vitna-sdk?style=flat-square)](https://github.com/convexityos/vitna-sdk/releases)
[![npm](https://img.shields.io/npm/v/vitna-web?style=flat-square)](https://www.npmjs.com/package/vitna-web)
[![PyPI](https://img.shields.io/pypi/v/vitna-web?style=flat-square)](https://pypi.org/project/vitna-web/)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg?style=flat-square)](LICENSE)

Official zero-dependency **JavaScript / TypeScript** and **Python** SDKs plus the **MCP server manifest** (`server.json`) for [Vitna](https://vitna.ai):

- **Web API, Search & Unblocker:** Clean Markdown scraping, crawling, SERP search, CDP browser connections, and unblocking with one platform key (`VITNA_KEY`).
- **Keyless signed Witness AI intelligence:** Live model pricing, provider terms, deprecation schedules, and cryptographic citations at `https://vitna.ai/api/v1` with no API key required.
- **Drop-in Agent Framework Tool Adapters:** Ready-to-wire tool schemas and executors for **Vercel AI SDK**, **OpenAI Chat & Responses API**, **Anthropic Tool Use**, **LangChain**, **CrewAI**, **LlamaIndex**, and **MCP**.
- **Deterministic citation grounding:** Offline citation parsing and overlap verification (`verifyAnswer` / `verify_answer`).

## Install

```bash
# JavaScript / TypeScript (Node 18.17+, Deno, Bun, Cloudflare Workers)
npm install vitna-web

# Python (3.9+, pure stdlib, zero runtime dependencies)
pip install vitna-web
```

## Quick start (JavaScript / TypeScript)

```js
import { createVitna } from "vitna-web";
import { createVitnaTools, toOpenAITools, toAnthropicTools } from "vitna-web/tools";

const vitna = createVitna({ apiKey: process.env.VITNA_KEY });

// Keyless signed Witness model pricing and market record
const markets = await vitna.intelligence.markets();

// Authenticated Web & Search
const page = await vitna.web.scrape("https://example.com", { format: "markdown" });
const hits = await vitna.search.search("vitna runtime", { maxResults: 5 });

// Drop-in agent tool schemas
const tools = createVitnaTools({ apiKey: process.env.VITNA_KEY });
const openaiTools = toOpenAITools(tools);
const anthropicTools = toAnthropicTools(tools);
```

See [`js/README.md`](js/README.md) for the full JS/TS reference.

## Quick start (Python)

```python
import os
from vitna_web import create_vitna, create_vitna_tools, to_openai_tools, to_anthropic_tools

vitna = create_vitna(api_key=os.environ.get("VITNA_KEY"))

# Keyless signed Witness market record
markets = vitna.intelligence.markets()

# Drop-in tool definitions for OpenAI, Anthropic, LangChain, CrewAI, LlamaIndex, MCP
tools = create_vitna_tools(api_key=os.environ.get("VITNA_KEY"))
openai_tools = to_openai_tools(tools)
anthropic_tools = to_anthropic_tools(tools)
```

See [`python/README.md`](python/README.md) for the full Python reference.

## MCP Server (`server.json`)

Vitna exposes two Streamable HTTP MCP endpoints documented in [`server.json`](server.json):

- **Keyless Witness Intelligence MCP:** `https://vitna.ai/api/v1/mcp`
- **Authenticated Web & Search MCP:** `https://web.vitna.ai/v1/mcp` (`Authorization: Bearer vitna_key_...`)

## Testing

```bash
node --test tests/js-sdk.test.mjs
python3 -m unittest discover -s tests -v
```

## License

Apache License 2.0. See [LICENSE](LICENSE).
