// First-party zero-dependency agent tool adapters for Vitna (`vitna-web` & `vitna-web/tools`).
//
// Exposes Vitna's Search, Web APIs, Unblocker, and keyless signed Witness
// intelligence as 14 canonical JSON-Schema tools plus drop-in adapters and
// dispatchers for:
//   - OpenAI Chat Completions & OpenAI Agents SDK (`toOpenAITools`, `executeOpenAIToolCall`)
//   - OpenAI Responses API (`toOpenAIResponsesTools`, `executeOpenAIToolCall`)
//   - Anthropic Messages API (`toAnthropicTools`, `executeAnthropicToolUse`)
//   - Vercel AI SDK v4/v5/v6 (`toVercelAITools`)
//   - Model Context Protocol (`toMcpTools`)
//   - Safe agent-loop dispatcher (`executeToolCall`)
//
// Uses zero runtime dependencies beyond the sibling Vitna SDK (`./index.mjs`).

import { VitnaError, createVitna } from "./index.mjs";

const SERP_ENGINES = Object.freeze([
  "google", "bing",
  "google_news", "google_images", "google_videos", "google_shopping", "google_local",
  "bing_news", "bing_images", "bing_videos", "bing_shopping", "bing_local", "bing_maps",
]);

export const VITNA_TOOL_NAMES = Object.freeze([
  "vitna_search",
  "vitna_answer",
  "vitna_serp",
  "vitna_similar",
  "vitna_read_page",
  "vitna_extract",
  "vitna_research",
  "vitna_verify_claim",
  "vitna_entity_dossier",
  "vitna_parse_document",
  "vitna_contents",
  "vitna_scrape",
  "vitna_unblock",
  "vitna_market_prices",
]);

function expectObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`${label} must be a JSON object`);
  }
  return value;
}

function requireString(value, name) {
  if (typeof value !== "string" || !value.trim()) {
    throw new TypeError(`${name} must be a non-empty string`);
  }
  return value.trim();
}

function optionalPositiveInt(value, name, max) {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new TypeError(`${name} must be an integer from 1 to ${max}`);
  }
  return value;
}

function parseArguments(raw) {
  if (raw === undefined || raw === null || raw === "") return {};
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return {};
    let parsed;
    try { parsed = JSON.parse(trimmed); } catch {
      throw new TypeError("Tool arguments must be valid JSON.");
    }
    return expectObject(parsed, "Tool arguments");
  }
  return expectObject(raw, "Tool arguments");
}

function errorPayload(error) {
  return {
    error: {
      code: typeof error?.code === "string" ? error.code : "tool_execution_error",
      message: typeof error?.message === "string" ? error.message : String(error),
      ...(typeof error?.status === "number" ? { status: error.status } : {}),
      ...(typeof error?.requestId === "string" && error.requestId ? { requestId: error.requestId } : {}),
    },
  };
}

function stripUndefined(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function buildToolDefinitions({ hasWeb, hasSearch, hasUnblocker, hasIntelligence, webClient, searchClient, unblockerClient, intelligenceClient }) {
  const registry = new Map();

  if (hasSearch) {
    registry.set("vitna_search", {
      name: "vitna_search",
      description: "Search Vitna's web and vertical indexes with hybrid/lexical retrieval, optional semantic minScore abstention, native Bing SERP fusion (webFallback), Exa-compatible category aliases, point-in-time asOf snapshots, and inline contents/excerpts/livecrawl.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: { type: "string", minLength: 1, maxLength: 1000, description: "Search query string." },
          index: { type: "string", description: "Target index: web (default), auto, or any vertical index (research, developer, filings, government, knowledge, etc.)." },
          category: { type: "string", description: "Category shorthand such as 'research paper', 'company', 'financial report', 'github', or 'news'." },
          retrieval: { type: "string", enum: ["lexical", "hybrid", "semantic"], description: "Retrieval mode." },
          maxResults: { type: "integer", minimum: 1, maximum: 100, description: "Maximum number of results to return." },
          minScore: { type: "number", exclusiveMinimum: 0, maximum: 1, description: "Optional semantic similarity cutoff (0 < minScore <= 1) for relevance abstention." },
          webFallback: { type: "string", enum: ["off", "auto", "always"], description: "Native live-web SERP fusion: off (default), auto, or always." },
          includeText: { type: "array", items: { type: "string" }, description: "Require every result to contain all listed phrases (1 to 5)." },
          excludeText: { type: "array", items: { type: "string" }, description: "Drop results containing any listed phrase (1 to 5)." },
          effort: { type: "string", enum: ["turbo", "fast", "balanced", "deep"], description: "Latency/recall preset." },
          domains: { type: "array", items: { type: "string" }, description: "Restrict results to these public domains." },
          excludeDomains: { type: "array", items: { type: "string" }, description: "Exclude results from these public domains." },
          startCrawlDate: { type: "string", description: "Keep only pages crawled on or after this date (YYYY-MM-DD or ISO 8601 UTC)." },
          endCrawlDate: { type: "string", description: "Keep only pages crawled on or before this date (YYYY-MM-DD or ISO 8601 UTC)." },
          maxAgeDays: { type: "integer", minimum: 1, maximum: 3650, description: "Prefer pages updated within this many days." },
          asOf: { type: "string", description: "Point-in-time snapshot cutoff (YYYY-MM-DD or ISO 8601 with UTC offset)." },
          contents: {
            type: "object",
            description: "Inline stored/livecrawl page contents (text, highlights, excerpts, summary, extras, subpages, subpageTarget, livecrawl).",
            additionalProperties: true,
          },
        },
      },
      async execute(rawArgs = {}, request) {
        const { query, ...options } = expectObject(rawArgs, "vitna_search arguments");
        const q = requireString(query, "query");
        optionalPositiveInt(options.maxResults, "maxResults", 100);
        return searchClient().search(q, stripUndefined(options), request);
      },
    });

    registry.set("vitna_answer", {
      name: "vitna_answer",
      description: "Generate a citation-grounded answer over Vitna Search with verbatim verification, optional native Bing webFallback, and strict JSON Schema outputSchema validation.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: { type: "string", minLength: 1, maxLength: 1000, description: "Question to answer from verified search evidence." },
          index: { type: "string", description: "Target index: web, auto, or a vertical index." },
          category: { type: "string", description: "Optional category shorthand." },
          minScore: { type: "number", exclusiveMinimum: 0, maximum: 1, description: "Optional semantic similarity cutoff." },
          webFallback: { type: "string", enum: ["off", "auto", "always"], description: "Native live-web SERP fusion mode." },
          synthesis: { type: "string", enum: ["auto", "llm", "extractive"], description: "Synthesis mode (auto, llm, or extractive)." },
          maxSources: { type: "integer", minimum: 1, maximum: 20, description: "Maximum number of source pages." },
          domains: { type: "array", items: { type: "string" } },
          excludeDomains: { type: "array", items: { type: "string" } },
          startCrawlDate: { type: "string" },
          endCrawlDate: { type: "string" },
          outputSchema: { type: "object", additionalProperties: true, description: "Optional JSON Schema for structured answer extraction." },
        },
      },
      async execute(rawArgs = {}, request) {
        const { query, ...options } = expectObject(rawArgs, "vitna_answer arguments");
        const q = requireString(query, "query");
        optionalPositiveInt(options.maxSources, "maxSources", 20);
        return searchClient().synthesizeAnswer(q, stripUndefined(options), request);
      },
    });

    registry.set("vitna_serp", {
      name: "vitna_serp",
      description: "Retrieve live structured Google or Bing SERP results across web, news, images, videos, shopping, and local verticals (including SerpApi vertical aliases like bing_news, bing_images, google_news, bing_maps).",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: { type: "string", minLength: 1, maxLength: 1000, description: "Search engine query." },
          engine: { type: "string", enum: [...SERP_ENGINES], description: "Search engine or vertical alias (google, bing, bing_news, bing_images, google_news, bing_maps, etc.)." },
          type: { type: "string", enum: ["web", "news", "images", "videos", "shopping", "local"], description: "Search vertical tab." },
          timeRange: { type: "string", enum: ["hour", "day", "week", "month", "year"], description: "Recency filter." },
          country: { type: "string", description: "Two-letter country code such as us or de." },
          language: { type: "string", description: "Language tag such as en or pt-BR." },
          maxResults: { type: "integer", minimum: 1, maximum: 30, description: "Maximum organic results (1 to 30)." },
          device: { type: "string", enum: ["desktop", "mobile"] },
          extras: { type: "boolean", description: "Include rich SERP features (answer box, knowledge graph, top stories, local results, PAA, ads)." },
          shape: { type: "string", enum: ["vitna", "serpapi"], description: "Response field naming convention." },
        },
      },
      async execute(rawArgs = {}, request) {
        const { query, ...options } = expectObject(rawArgs, "vitna_serp arguments");
        const q = requireString(query, "query");
        return searchClient().serp(q, stripUndefined(options), request);
      },
    });

    registry.set("vitna_similar", {
      name: "vitna_similar",
      description: "Find nearest semantically similar indexed pages for a public HTTPS URL, with optional minScore relevance cutoff and inline contents.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["url"],
        properties: {
          url: { type: "string", description: "Seed public HTTPS URL." },
          index: { type: "string", description: "Target index." },
          maxResults: { type: "integer", minimum: 1, maximum: 100 },
          minScore: { type: "number", exclusiveMinimum: 0, maximum: 1 },
          domains: { type: "array", items: { type: "string" } },
          excludeDomains: { type: "array", items: { type: "string" } },
          startCrawlDate: { type: "string" },
          endCrawlDate: { type: "string" },
          contents: { type: "object", additionalProperties: true },
        },
      },
      async execute(rawArgs = {}, request) {
        const { url, ...options } = expectObject(rawArgs, "vitna_similar arguments");
        const u = requireString(url, "url");
        return searchClient().similar(u, stripUndefined(options), request);
      },
    });

    registry.set("vitna_contents", {
      name: "vitna_contents",
      description: "Batch-hydrate stored index contents and optional bounded livecrawl for 1 to 20 public HTTPS URLs (text, highlights, excerpts, summary, extras links/imageLinks, same-origin subpages, injection guard, token budgets).",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["urls"],
        properties: {
          urls: { type: "array", minItems: 1, maxItems: 20, items: { type: "string" }, description: "1 to 20 public HTTPS URLs to hydrate." },
          index: { type: "string", description: "Optional index to read stored text from (web default or a vertical index)." },
          query: { type: "string", description: "Optional query guiding highlights, excerpts, and summary selection." },
          text: { oneOf: [{ type: "boolean" }, { type: "object", additionalProperties: true }] },
          highlights: { oneOf: [{ type: "boolean" }, { type: "object", additionalProperties: true }] },
          excerpts: { oneOf: [{ type: "boolean" }, { type: "object", additionalProperties: true }] },
          summary: { oneOf: [{ type: "boolean" }, { type: "object", additionalProperties: true }] },
          extras: { type: "object", additionalProperties: true, description: "Extract outgoing links ({ links: 0..20, imageLinks: 0..10 })." },
          subpages: { type: "integer", minimum: 0, maximum: 5, description: "Discover and hydrate up to 5 same-origin subpages per URL." },
          subpageTarget: { oneOf: [{ type: "string" }, { type: "array", items: { type: "string" } }], description: "Keyword(s) prioritizing which same-origin subpages to hydrate." },
          livecrawl: { type: "string", enum: ["never", "fallback", "preferred", "always"] },
          livecrawlTimeoutMs: { type: "integer", minimum: 500, maximum: 15000 },
          maxTotalCharacters: { type: "integer", minimum: 100, maximum: 400000 },
          maxTotalTokens: { type: "integer", minimum: 25, maximum: 100000 },
          injection: { type: "string", enum: ["scan", "strip"] },
          asOf: { type: "string" },
        },
      },
      async execute(rawArgs = {}, request) {
        const { urls, ...options } = expectObject(rawArgs, "vitna_contents arguments");
        if (!Array.isArray(urls) || urls.length === 0) {
          throw new TypeError("vitna_contents requires a non-empty array 'urls'");
        }
        return searchClient().contents(urls, stripUndefined(options), request);
      },
    });

    if (!hasWeb) {
      registry.set("vitna_research", {
        name: "vitna_research",
        description: "Build a cited source brief over Vitna Search with optional grounded answer synthesis (extractive, auto, or BYOK LLM) and strict JSON Schema outputSchema validation.",
        parameters: {
          type: "object",
          additionalProperties: false,
          required: ["query"],
          properties: {
            query: { type: "string", minLength: 1, maxLength: 1000, description: "Research question or topic." },
            maxSources: { type: "integer", minimum: 1, maximum: 5 },
            maxCharacters: { type: "integer", minimum: 1, maximum: 16000 },
            domains: { type: "array", items: { type: "string" } },
            excludeDomains: { type: "array", items: { type: "string" } },
            maxAgeDays: { type: "integer", minimum: 1, maximum: 3650 },
            synthesize: { oneOf: [{ type: "boolean" }, { type: "string", enum: ["auto", "llm", "extractive"] }] },
            outputSchema: { type: "object", additionalProperties: true, description: "Optional JSON Schema strictly validated against synthesized data." },
          },
        },
        async execute(rawArgs = {}, request) {
          const { query, ...options } = expectObject(rawArgs, "vitna_research arguments");
          const q = requireString(query, "query");
          return searchClient().research(q, stripUndefined(options), request);
        },
      });
    }
  } else if (hasWeb) {
    registry.set("vitna_search", {
      name: "vitna_search",
      description: "Search Vitna's web and vertical indexes through the Web API, with optional minScore abstention, webFallback SERP fusion, contents, and one-call live scraping.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: { type: "string", minLength: 1, maxLength: 1000, description: "Search query string." },
          index: { type: "string", description: "Target index: web (default), auto, or a vertical index." },
          maxResults: { type: "integer", minimum: 1, maximum: 20 },
          minScore: { type: "number", exclusiveMinimum: 0, maximum: 1 },
          webFallback: { type: "string", enum: ["off", "auto", "always"] },
          includeText: { type: "array", items: { type: "string" }, description: "Require every result to contain all listed phrases (1 to 5)." },
          excludeText: { type: "array", items: { type: "string" }, description: "Drop results containing any listed phrase (1 to 5)." },
          effort: { type: "string", enum: ["turbo", "fast", "balanced", "deep"] },
          domains: { type: "array", items: { type: "string" } },
          excludeDomains: { type: "array", items: { type: "string" } },
          startCrawlDate: { type: "string" },
          endCrawlDate: { type: "string" },
          asOf: { type: "string" },
          contents: { type: "object", additionalProperties: true },
          scrape: { oneOf: [{ type: "boolean" }, { type: "object", additionalProperties: true }] },
        },
      },
      async execute(rawArgs = {}, request) {
        const { query, ...options } = expectObject(rawArgs, "vitna_search arguments");
        const q = requireString(query, "query");
        return webClient().search(q, stripUndefined(options), request);
      },
    });
  }

  if (hasWeb) {
    registry.set("vitna_read_page", {
      name: "vitna_read_page",
      description: "Read a public HTTPS web page as clean Markdown or text with adaptive rendering, optional verbatim highlights, page-grounded question answering, prompt-injection stripping, and PII redaction.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["url"],
        properties: {
          url: { type: "string", description: "Public HTTPS URL to read." },
          format: { type: "string", enum: ["markdown", "text", "html"] },
          maxCharacters: { type: "integer", minimum: 1, maximum: 100000 },
          render: { oneOf: [{ type: "boolean" }, { type: "string", enum: ["auto"] }] },
          onlyMainContent: { type: "boolean" },
          highlights: { oneOf: [{ type: "boolean" }, { type: "object", additionalProperties: true }] },
          question: { type: "string" },
          injection: { type: "string", enum: ["scan", "strip"] },
          redact: { oneOf: [{ type: "boolean" }, { type: "array", items: { type: "string" } }] },
        },
      },
      async execute(rawArgs = {}, request) {
        const { url, ...options } = expectObject(rawArgs, "vitna_read_page arguments");
        const u = requireString(url, "url");
        return webClient().read(u, stripUndefined(options), request);
      },
    });

    registry.set("vitna_scrape", {
      name: "vitna_scrape",
      description: "Fetch and convert a web page or document into clean Markdown or text with optional JS rendering, prompt-injection stripping (default strip), and PII redaction.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["url"],
        properties: {
          url: { type: "string", description: "Public http(s) URL to scrape." },
          format: { type: "string", enum: ["markdown", "text", "html"], description: "Output format (default markdown)." },
          render: { oneOf: [{ type: "boolean" }, { type: "string", enum: ["auto"] }], description: "Whether to render JavaScript (default auto)." },
          maxCharacters: { type: "integer", minimum: 1, maximum: 500000, description: "Maximum content characters to return." },
          injection: { type: "string", enum: ["scan", "detect", "strip"], description: "Prompt-injection scanning/stripping mode (default strip)." },
        },
      },
      async execute(rawArgs = {}, request) {
        const { url, ...options } = expectObject(rawArgs, "vitna_scrape arguments");
        const u = requireString(url, "url");
        optionalPositiveInt(options.maxCharacters, "maxCharacters", 500_000);
        return webClient().scrape(
          u,
          {
            format: "markdown",
            render: "auto",
            injection: "strip",
            ...stripUndefined(options),
          },
          request,
        );
      },
    });

    registry.set("vitna_extract", {
      name: "vitna_extract",
      description: "Extract structured fields from one or more public HTTPS pages using CSS selectors, JSON Schema, plain-language prompt, or a saved/built-in extraction recipe.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          url: { type: "string", description: "Target public HTTPS URL (or starting URL when maxPages > 1)." },
          urls: { type: "array", items: { type: "string" }, description: "Up to 20 public HTTPS URLs." },
          selectors: { type: "object", additionalProperties: true },
          schema: { type: "object", additionalProperties: true },
          prompt: { type: "string" },
          recipe: { type: "string" },
          maxPages: { type: "integer", minimum: 1, maximum: 20 },
          render: { oneOf: [{ type: "boolean" }, { type: "string", enum: ["auto"] }] },
        },
      },
      async execute(rawArgs = {}, request) {
        return webClient().extract(stripUndefined(expectObject(rawArgs, "vitna_extract arguments")), request);
      },
    });

    registry.set("vitna_research", {
      name: "vitna_research",
      description: "Run bounded multi-page web research across search hits or seed URLs with optional link following, returning a cited answer or structured JSON matching schema.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: { type: "string", minLength: 1, maxLength: 1000, description: "Research question or goal." },
          urls: { type: "array", items: { type: "string" }, description: "Optional seed URLs instead of search discovery." },
          domains: { type: "array", items: { type: "string" }, description: "Optional allowlist of domains." },
          followLinks: { type: "boolean" },
          maxSources: { type: "integer", minimum: 1, maximum: 20 },
          maxPages: { type: "integer", minimum: 1, maximum: 50 },
          maxRounds: { type: "integer", minimum: 1, maximum: 3 },
          answer: { type: "boolean" },
          schema: { type: "object", additionalProperties: true },
          render: { oneOf: [{ type: "boolean" }, { type: "string", enum: ["auto"] }] },
        },
      },
      async execute(rawArgs = {}, request) {
        const { query, ...options } = expectObject(rawArgs, "vitna_research arguments");
        const q = requireString(query, "query");
        optionalPositiveInt(options.maxPages, "maxPages", 50);
        return webClient().research(q, stripUndefined(options), request);
      },
    });

    registry.set("vitna_verify_claim", {
      name: "vitna_verify_claim",
      description: "Deterministically verify a factual claim against live pages or search discovery, returning a verdict, verbatim evidence passages with character offsets, and a SHA-256 attestation digest.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["claim"],
        properties: {
          claim: { type: "string", minLength: 3, maxLength: 2000, description: "Factual statement to verify." },
          urls: { type: "array", items: { type: "string" }, description: "Optional 1 to 10 public HTTPS URLs to inspect." },
          query: { type: "string", description: "Optional discovery query (cannot accompany urls)." },
          maxSources: { type: "integer", minimum: 1, maximum: 10 },
          minOverlap: { type: "number", minimum: 0, maximum: 1 },
          render: { oneOf: [{ type: "boolean" }, { type: "string", enum: ["auto"] }] },
        },
      },
      async execute(rawArgs = {}, request) {
        const { claim, ...options } = expectObject(rawArgs, "vitna_verify_claim arguments");
        const c = requireString(claim, "claim");
        return webClient().verify(c, stripUndefined(options), request);
      },
    });

    registry.set("vitna_entity_dossier", {
      name: "vitna_entity_dossier",
      description: "Build a live company footprint and alt-data dossier across web profile, ATS open roles, Investor Relations releases, DNS/SaaS infrastructure, SEC filings, and recent news.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["domain"],
        properties: {
          domain: { type: "string", description: "Company domain name (e.g. stripe.com) or public HTTPS URL." },
          name: { type: "string", description: "Optional company legal or brand name." },
          ticker: { type: "string", description: "Optional stock ticker symbol." },
          modules: { type: "array", items: { type: "string", enum: ["profile", "careers", "ir", "infra", "filings", "news"] } },
          maxItems: { type: "integer", minimum: 1, maximum: 50 },
        },
      },
      async execute(rawArgs = {}, request) {
        const { domain, ...options } = expectObject(rawArgs, "vitna_entity_dossier arguments");
        const d = requireString(domain, "domain");
        return webClient().entity(d, stripUndefined(options), request);
      },
    });

    registry.set("vitna_parse_document", {
      name: "vitna_parse_document",
      description: "Parse a PDF, DOCX, XLSX, or PPTX document from a public HTTPS URL into structured pages, tables, Markdown, and exact character offsets with optional self-hosted OCR.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["url"],
        properties: {
          url: { type: "string", description: "Public HTTPS URL of the document." },
          kind: { type: "string", enum: ["pdf", "docx", "xlsx", "pptx"] },
          format: { type: "string", enum: ["structured", "markdown", "both"] },
          maxPages: { type: "integer", minimum: 1, maximum: 500 },
          maxCharacters: { type: "integer", minimum: 100, maximum: 1000000 },
          ocr: { type: "string", enum: ["off", "auto", "force"] },
          render: { oneOf: [{ type: "boolean" }, { type: "string", enum: ["auto"] }] },
        },
      },
      async execute(rawArgs = {}, request) {
        const opts = expectObject(rawArgs, "vitna_parse_document arguments");
        requireString(opts.url, "url");
        return webClient().parse(stripUndefined(opts), request);
      },
    });
  }

  if (hasUnblocker) {
    registry.set("vitna_unblock", {
      name: "vitna_unblock",
      description: "Fetch a protected public HTTPS page through Vitna Unblocker with adaptive anti-bot escalation and challenge telemetry.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["url"],
        properties: {
          url: { type: "string", description: "Public HTTPS URL to unblock." },
          output: { type: "string", enum: ["markdown", "text", "html", "json"], description: "Response content format (default markdown)." },
          country: { type: "string", description: "Optional two-letter uppercase ISO country code (e.g. US, DE)." },
          render: { type: "boolean", description: "Whether to execute page JavaScript in a managed browser." },
        },
      },
      async execute(rawArgs = {}, request) {
        const { url, ...options } = expectObject(rawArgs, "vitna_unblock arguments");
        const u = requireString(url, "url");
        return unblockerClient().unblock(
          u,
          {
            output: "markdown",
            ...stripUndefined(options),
          },
          request,
        );
      },
    });
  }

  if (hasIntelligence) {
    registry.set("vitna_market_prices", {
      name: "vitna_market_prices",
      description: "Read verified, signed AI model, GPU compute, and cloud pricing directly from Vitna's keyless public Witness intelligence record.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          componentClass: {
            type: "string",
            description: "Market class to query (e.g. model, compute, embedding, speech, image, search). Omit to list all tracked markets.",
          },
          provider: { type: "string", description: "Optional provider slug filter (e.g. openai, anthropic, deepseek)." },
          model: { type: "string", description: "Optional model name filter." },
          currency: { type: "string", description: "Optional ISO currency code (e.g. USD, EUR)." },
        },
      },
      async execute(rawArgs = {}, request) {
        const args = expectObject(rawArgs, "vitna_market_prices arguments");
        if (!args.componentClass) {
          return intelligenceClient().markets(request);
        }
        const componentClass = requireString(args.componentClass, "componentClass");
        return intelligenceClient().tape(
          componentClass,
          {
            ...(args.provider !== undefined ? { provider: args.provider } : {}),
            ...(args.model !== undefined ? { model: args.model } : {}),
            ...(args.currency !== undefined ? { currency: args.currency } : {}),
            ...request,
          },
        );
      },
    });
  }

  return registry;
}

/**
 * Create a curated set of agent-ready Vitna tools backed by explicit client
 * instances (`{ web, search, unblocker, intelligence }`) and/or a lazy unified
 * suite (`{ apiKey, fetch, ... }`).
 *
 * When explicit client instances are passed without suite credentials/options,
 * only tools backed by the provided clients are returned. Otherwise a lazy
 * `createVitna(...)` suite backs all 14 canonical tools (including keyless
 * `vitna_market_prices`).
 */
export function createVitnaTools(options = {}) {
  const {
    web,
    search,
    unblocker,
    intelligence,
    tools,
    include,
    ...suiteOptions
  } = options;

  if (tools !== undefined && include !== undefined) {
    throw new TypeError("createVitnaTools accepts either tools or include, not both");
  }
  const requested = tools !== undefined ? tools : include;
  if (requested !== undefined) {
    if (!Array.isArray(requested) || requested.length === 0) {
      throw new TypeError("tools/include must be a non-empty array of Vitna tool names");
    }
    for (const name of requested) {
      if (typeof name !== "string" || !VITNA_TOOL_NAMES.includes(name)) {
        throw new TypeError(`unknown Vitna tool "${String(name)}"; supported: ${VITNA_TOOL_NAMES.join(", ")}`);
      }
    }
  }

  const hasExplicitClients = Boolean(web || search || unblocker || intelligence);
  const hasSuiteOptions = Object.values(suiteOptions).some((value) => value !== undefined);
  const useSuite = !hasExplicitClients || hasSuiteOptions;

  let suite;
  const getSuite = () => {
    suite ??= createVitna(suiteOptions);
    return suite;
  };

  const available = buildToolDefinitions({
    hasWeb: Boolean(web) || useSuite,
    hasSearch: Boolean(search) || useSuite,
    hasUnblocker: Boolean(unblocker) || useSuite,
    hasIntelligence: Boolean(intelligence) || useSuite,
    webClient: () => web ?? getSuite().web,
    searchClient: () => search ?? getSuite().search,
    unblockerClient: () => unblocker ?? getSuite().unblocker,
    intelligenceClient: () => intelligence ?? getSuite().intelligence,
  });

  if (requested === undefined) {
    return VITNA_TOOL_NAMES.filter((name) => available.has(name)).map((name) => available.get(name));
  }

  const selected = [];
  const seen = new Set();
  for (const name of requested) {
    if (!available.has(name)) {
      throw new TypeError(`tool "${name}" requires the matching Vitna, VitnaSearch, VitnaUnblocker, or VitnaIntelligence client`);
    }
    if (!seen.has(name)) {
      seen.add(name);
      selected.push(available.get(name));
    }
  }
  return selected;
}

/** Convert Vitna tools to OpenAI Chat Completions / Agents SDK `tools` format. */
export function toOpenAITools(tools) {
  return tools.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}

/** Convert Vitna tools to OpenAI Responses API `tools` format. */
export function toOpenAIResponsesTools(tools) {
  return tools.map((tool) => ({
    type: "function",
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));
}

/** Convert Vitna tools to Anthropic Messages API `tools` format. */
export function toAnthropicTools(tools) {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.parameters,
  }));
}

/** Convert Vitna tools into MCP `tools/list` tool definitions. */
export function toMcpTools(tools) {
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.parameters,
  }));
}

/**
 * Convert Vitna tools to a Vercel AI SDK tool map (`Record<name, Tool>`).
 * Pass `{ jsonSchema }` from `"ai"` when targeting Vercel AI SDK v4/v5/v6 so
 * each schema is wrapped with AI SDK's `jsonSchema(...)` helper.
 */
export function toVercelAITools(tools, { jsonSchema } = {}) {
  if (jsonSchema !== undefined && typeof jsonSchema !== "function") {
    throw new TypeError("jsonSchema must be a function (such as jsonSchema from 'ai')");
  }
  const map = {};
  for (const tool of tools) {
    const schema = jsonSchema ? jsonSchema(tool.parameters) : tool.parameters;
    map[tool.name] = {
      description: tool.description,
      inputSchema: schema,
      parameters: schema,
      execute: (args, options) => tool.execute(args, options?.abortSignal ? { signal: options.abortSignal } : undefined),
    };
  }
  return map;
}

async function invokeToolRaw(tools, name, args, request) {
  const tool = tools.find((entry) => entry.name === name);
  if (!tool) throw new TypeError(`unknown tool: ${String(name)}`);
  const parsed = parseArguments(args);
  return tool.execute(parsed, request);
}

/**
 * Safely execute a named tool call from an LLM response (OpenAI, Anthropic, or
 * custom agent loop). Accepts either a parsed argument object or a JSON string
 * and returns a structured `{ ok: true, name, data }` or `{ ok: false, name, error }`
 * envelope without throwing into the model loop.
 */
export async function executeToolCall(tools, name, args = {}, request) {
  const tool = tools.find((entry) => entry.name === name);
  if (!tool) {
    return {
      ok: false,
      name: String(name ?? ""),
      error: { code: "unknown_tool", message: `Unknown Vitna tool: ${String(name ?? "")}.` },
    };
  }

  let parsed;
  try {
    parsed = parseArguments(args);
  } catch (error) {
    return {
      ok: false,
      name: tool.name,
      error: {
        code: "invalid_arguments",
        message: error instanceof Error ? error.message : "Tool arguments must be valid JSON.",
      },
    };
  }

  try {
    const data = await tool.execute(parsed, request);
    return { ok: true, name: tool.name, data };
  } catch (error) {
    if (request?.signal?.aborted) throw error;
    if (error instanceof VitnaError) {
      return {
        ok: false,
        name: tool.name,
        error: {
          code: error.code,
          message: error.message,
          ...(error.status !== null ? { status: error.status } : {}),
          ...(error.requestId ? { requestId: error.requestId } : {}),
        },
      };
    }
    return {
      ok: false,
      name: tool.name,
      error: {
        code: error instanceof TypeError ? "invalid_arguments" : "tool_execution_failed",
        message: error instanceof Error ? error.message : "Tool execution failed.",
      },
    };
  }
}

/**
 * Execute an OpenAI Chat Completions or Responses API tool call object and
 * return the corresponding tool result message without throwing on tool errors.
 */
export async function executeOpenAIToolCall(tools, toolCall, request) {
  const call = expectObject(toolCall, "toolCall");
  const isResponses = typeof call.call_id === "string" && !call.function;
  const name = isResponses ? call.name : call.function?.name;
  const rawArgs = isResponses ? call.arguments : call.function?.arguments;
  let payload;
  try {
    payload = await invokeToolRaw(tools, name, rawArgs, request);
  } catch (error) {
    if (request?.signal?.aborted) throw error;
    payload = errorPayload(error);
  }
  const serialized = JSON.stringify(payload);
  if (isResponses) {
    return { type: "function_call_output", call_id: call.call_id, output: serialized };
  }
  return { role: "tool", tool_call_id: call.id, name, content: serialized };
}

/**
 * Execute an Anthropic Messages API `tool_use` content block and return a
 * `tool_result` content block (with `is_error: true` on execution failures).
 */
export async function executeAnthropicToolUse(tools, toolUse, request) {
  const block = expectObject(toolUse, "toolUse");
  try {
    const result = await invokeToolRaw(tools, block.name, block.input, request);
    return {
      type: "tool_result",
      tool_use_id: block.id,
      content: JSON.stringify(result),
    };
  } catch (error) {
    if (request?.signal?.aborted) throw error;
    return {
      type: "tool_result",
      tool_use_id: block.id,
      is_error: true,
      content: JSON.stringify(errorPayload(error)),
    };
  }
}
