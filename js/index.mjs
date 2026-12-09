// The Vitna Web API and Vitna Search from JavaScript: a method for every
// route, typed in index.d.mts. It needs nothing but fetch and web streams,
// which Node 18.17 and later, Deno, Bun and Workers provide; its tests run on
// Node 24.
//
// What it adds over fetch: the key on every request, an error that carries
// the API's own code (and the step a browser action failed at), retries where
// a retry cannot repeat work, waiting on background jobs, research's event
// stream as an async iterator, and Search's grounded answers, written by the
// caller's own model endpoint and checked against verbatim passages here.

import { MAX_PLANNED_QUERIES, answerMessages, mergeEvidence, parsePlan, planMessages } from "./answer.mjs";
// A byte-for-byte copy of platform/search/grounding.mjs; tests/sdk-js-search.test.mjs holds the two equal.
import { INSUFFICIENT_EVIDENCE, verifyAnswer } from "./grounding.mjs";
export { verifyAnswer, parseCitedAnswer, INSUFFICIENT_EVIDENCE, GROUNDING_REASONS, GROUNDING_MIN_OVERLAP } from "./grounding.mjs";
// A byte-for-byte copy of platform/docs/speculate.mjs; tests/sdk-js-search.test.mjs holds the two equal.
export {
  SANITY_BENCHMARK,
  MAX_QUESTION_CHARS,
  QUESTION_STOP_WORDS,
  questionTerms,
  scoreEntries,
  chooseSource,
  routeQuestion,
  speculateDocs,
  SpeculationCache,
  buildBenchmarkReceipt,
  synthesizeGroundedAnswer,
} from "./speculate.mjs";

export {
  VITNA_TOOL_NAMES,
  createVitnaTools,
  toOpenAITools,
  toOpenAIResponsesTools,
  toAnthropicTools,
  toMcpTools,
  toVercelAITools,
  executeToolCall,
  executeOpenAIToolCall,
  executeAnthropicToolUse,
} from "./tools.mjs";

export const DEFAULT_BASE_URL = "https://web.vitna.ai";
export const DEFAULT_SEARCH_URL = "https://search.vitna.ai";
export const DEFAULT_UNBLOCKER_URL = "https://unblock.vitna.ai";
export const DEFAULT_INTELLIGENCE_URL = "https://vitna.ai";
const TERMINAL = new Set(["completed", "failed", "cancelled"]);
const SERP_TERMINAL = new Set(["completed", "partial", "failed", "cancelled", "interrupted"]);

/** A failed request: the API's code and message, with its request id when it sent one. */
export class VitnaError extends Error {
  constructor(message, { status = null, code = "request_failed", action, upstreamStatusCode, requestId = null, retryAfter = null, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = "VitnaError";
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.retryAfter = retryAfter;
    if (action) this.action = action;
    if (typeof upstreamStatusCode === "number") this.upstreamStatusCode = upstreamStatusCode;
  }
}

const delay = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason);
  const timer = setTimeout(() => { signal?.removeEventListener("abort", stop); resolve(); }, ms);
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  signal?.addEventListener("abort", stop, { once: true });
});
function parseRetryAfter(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds;
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) return Math.max(0, Math.ceil((dateMs - Date.now()) / 1000));
  return null;
}
// One path segment. Encoding keeps a slash inside it, and a dot segment is
// refused, since "/v1/jobs/.." would resolve to a different route.
const segment = (value, name) => {
  if (typeof value !== "string" || !value || value === "." || value === "..") throw new TypeError(`${name} must be a non-empty string other than . or ..`);
  return encodeURIComponent(value);
};
const environmentKey = () => { try { return globalThis.process?.env?.VITNA_WEB_KEY ?? globalThis.process?.env?.VITNA_KEY; } catch { return undefined; } };
const isLoopbackBaseUrl = (baseUrl) => {
  try {
    const h = new URL(baseUrl).hostname.toLowerCase();
    return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1";
  } catch {
    return false;
  }
};
// Search and Unblocker take their own keys or the org's platform key, which every hosted API accepts.
const searchEnvironmentKey = () => { try { return globalThis.process?.env?.VITNA_SEARCH_KEY ?? globalThis.process?.env?.VITNA_KEY; } catch { return undefined; } };
const unblockerEnvironmentKey = () => { try { return globalThis.process?.env?.VITNA_UNBLOCK_KEY ?? globalThis.process?.env?.VITNA_KEY; } catch { return undefined; } };
// AbortSignal.any arrived in Node 20.3; Node 18 combines signals by hand.
function anySignal(signals) {
  if (typeof AbortSignal.any === "function") return AbortSignal.any(signals);
  const controller = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) { controller.abort(signal.reason); break; }
    signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true, signal: controller.signal });
  }
  return controller.signal;
}

/** Reads server-sent events: one { event, data } per frame, data parsed as JSON. */
async function* events(body) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffered = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (value) buffered += value.replace(/\r\n/g, "\n");
      let end;
      while ((end = buffered.indexOf("\n\n")) !== -1) {
        const frame = buffered.slice(0, end);
        buffered = buffered.slice(end + 2);
        let event = "message";
        const data = [];
        for (const line of frame.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        }
        if (data.length) yield { event, data: JSON.parse(data.join("\n")) };
      }
      if (done) return;
    }
  } finally { reader.releaseLock(); }
}

const BYOK_PROVIDERS = new Set(["openai", "openrouter", "together", "groq", "fireworks", "deepseek", "xai"]);
function byokHeaders(llm) {
  if (llm === undefined || llm === null) return {};
  if (typeof llm !== "object" || Array.isArray(llm)) throw new TypeError("llm must be an object with model, apiKey, and provider or url");
  const { provider, url, model, apiKey } = llm;
  if (typeof model !== "string" || !model.trim() || model.length > 128 || /[\r\n\p{Cc}]/u.test(model)) {
    throw new TypeError("llm.model must be a non-empty string of at most 128 characters");
  }
  if (typeof apiKey !== "string" || !apiKey.trim() || /[\r\n\p{Cc}]/u.test(apiKey)) {
    throw new TypeError("llm.apiKey must be a non-empty string without control characters");
  }
  const headers = { "x-vitna-llm-model": model.trim(), "x-vitna-llm-key": apiKey.trim() };
  if (provider !== undefined && url !== undefined) {
    throw new TypeError("provide llm.provider or llm.url, not both");
  }
  if (provider !== undefined) {
    if (typeof provider !== "string" || !BYOK_PROVIDERS.has(provider.trim().toLowerCase())) {
      throw new TypeError(`llm.provider must be one of ${[...BYOK_PROVIDERS].join(", ")}`);
    }
    headers["x-vitna-llm-provider"] = provider.trim().toLowerCase();
  } else if (url !== undefined) {
    let parsed;
    try { parsed = new URL(url); } catch { parsed = null; }
    if (!parsed || !["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw new TypeError("llm.url must be a valid http(s) URL without credentials");
    }
    headers["x-vitna-llm-url"] = parsed.href;
  } else {
    throw new TypeError("llm requires either provider or url");
  }
  return headers;
}

class Transport {
  #token; #baseUrl; #fetch; #maxRetries; #timeoutMs;
  // `token: null` sends no credential, for the one route that takes none.
  constructor({ token, baseUrl, fetch, maxRetries, timeoutMs, keyHint = "VITNA_WEB_KEY" }) {
    if (token !== null && (typeof token !== "string" || !token)) throw new TypeError(`an API key is required: pass apiKey or set ${keyHint}`);
    if (typeof fetch !== "function") throw new TypeError("fetch is not available; pass one as options.fetch");
    if (!Number.isSafeInteger(maxRetries) || maxRetries < 0 || maxRetries > 10) throw new TypeError("maxRetries must be an integer from 0 to 10");
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new TypeError("timeoutMs must be a positive integer");
    const base = new URL(baseUrl);
    if (!["https:", "http:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) throw new TypeError("baseUrl must be an http(s) origin, optionally with a path");
    this.#token = token; this.#baseUrl = base.href.replace(/\/+$/, ""); this.#fetch = fetch; this.#maxRetries = maxRetries; this.#timeoutMs = timeoutMs;
  }

  /**
   * One API call. A 429 is retried after its Retry-After, since the API
   * refused it before doing any work; a GET or DELETE is also retried after a
   * network failure or a 502, 503 or 504. A POST is never retried otherwise,
   * because it may already have read (and counted) pages.
   */
  async send(method, path, { body, query, signal, timeoutMs = this.#timeoutMs, stream = false, raw = false, acceptHtml = false, llm } = {}) {
    const url = new URL(`${this.#baseUrl}${path}`);
    for (const [name, value] of Object.entries(query ?? {})) if (value !== undefined && value !== null) url.searchParams.set(name, Array.isArray(value) ? value.join(",") : String(value));
    const idempotent = method === "GET" || method === "DELETE";
    const acceptHeader = stream ? "text/event-stream" : acceptHtml ? "application/json, text/html" : "application/json";
    const extraHeaders = byokHeaders(llm);
    for (let attempt = 0; ; attempt++) {
      const bounded = anySignal([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
      let response;
      try {
        response = await this.#fetch(url, { method, signal: bounded, headers: { ...(this.#token === null ? {} : { authorization: `Bearer ${this.#token}` }), accept: acceptHeader, ...(body === undefined ? {} : { "content-type": "application/json" }), ...extraHeaders }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      } catch (error) {
        if (signal?.aborted) throw signal.reason;
        const timedOut = bounded.aborted;
        if (idempotent && !timedOut && attempt < this.#maxRetries) { await delay(500 * 2 ** attempt, signal); continue; }
        throw new VitnaError(timedOut ? `The request did not finish within ${timeoutMs} ms.` : "The request could not reach the API.", { code: timedOut ? "client_timeout" : "network_error", cause: error });
      }
      if (response.ok) {
        if (stream) return response.body;
        if (raw) return { body: await response.text(), contentType: response.headers.get("content-type"), headers: response.headers };
        const text = await response.text();
        if (acceptHtml && /^text\/html(?:\s*;|$)/i.test(response.headers.get("content-type") ?? "")) return text;
        if (!text) return {};
        try { return JSON.parse(text); }
        catch (error) {
          throw new VitnaError(`The API returned invalid JSON (HTTP ${response.status}).`, {
            status: response.status,
            code: "invalid_response",
            requestId: response.headers.get("x-request-id"),
            cause: error,
          });
        }
      }
      const failure = await this.#failure(response);
      const retryable = response.status === 429 || idempotent && [502, 503, 504].includes(response.status);
      if (retryable && attempt < this.#maxRetries) { await delay(failure.retryAfter !== null ? Math.min(failure.retryAfter, 120) * 1000 : 1000 * 2 ** attempt, signal); continue; }
      throw failure;
    }
  }

  wsConnection(path, query = {}, extraHeaders = {}) {
    const url = new URL(`${this.#baseUrl}${path}`);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    for (const [name, value] of Object.entries(query)) if (value !== undefined && value !== null) url.searchParams.set(name, String(value));
    const headers = this.#token === null ? {} : { authorization: `Bearer ${this.#token}` };
    for (const [name, value] of Object.entries(extraHeaders)) if (value !== undefined && value !== null) headers[name] = String(value);
    return { url: url.href, headers };
  }

  async #failure(response) {
    let parsed;
    try { parsed = await response.json(); } catch { parsed = undefined; }
    const error = parsed?.error;
    const upstreamStatusCode = typeof error?.statusCode === "number" ? error.statusCode : typeof error?.targetStatus === "number" ? error.targetStatus : undefined;
    return new VitnaError(typeof error?.message === "string" ? error.message : `The API answered HTTP ${response.status}.`, {
      status: response.status, code: typeof error?.code === "string" ? error.code : "http_error", action: error?.action,
      upstreamStatusCode,
      requestId: parsed?.meta?.requestId ?? response.headers.get("x-request-id"), retryAfter: parseRetryAfter(response.headers.get("retry-after")),
    });
  }
}

/** A client for one API key. */
export class Vitna {
  #http;
  constructor({ apiKey = environmentKey(), baseUrl = DEFAULT_BASE_URL, fetch = globalThis.fetch?.bind(globalThis), maxRetries = 2, timeoutMs = 120_000 } = {}) {
    const token = (apiKey === undefined || apiKey === null) && isLoopbackBaseUrl(baseUrl) ? null : apiKey;
    this.#http = new Transport({ token, baseUrl, fetch, maxRetries, timeoutMs, keyHint: "VITNA_WEB_KEY or VITNA_KEY" });
    const call = (method, path, options) => this.#http.send(method, path, options);
    const post = (path, body, call_ = {}) => call("POST", path, { ...call_, body });
    this.monitors = {
      create: (options, request) => post("/v1/monitors", options, request),
      list: (request) => call("GET", "/v1/monitors", request),
      get: (id, request) => call("GET", `/v1/monitors/${segment(id, "id")}`, request),
      delete: (id, request) => call("DELETE", `/v1/monitors/${segment(id, "id")}`, request),
      check: (id, request) => post(`/v1/monitors/${segment(id, "id")}/check`, undefined, request),
    };
    this.recipes = {
      draft: (options, request) => post("/v1/recipes/draft", options, request),
      create: (options, request) => post("/v1/recipes", options, request),
      list: ({ scope, ...request } = {}) => call("GET", "/v1/recipes", { ...request, query: { scope } }),
      get: (id, request) => call("GET", `/v1/recipes/${segment(id, "id")}`, request),
      delete: (id, request) => call("DELETE", `/v1/recipes/${segment(id, "id")}`, request),
    };
    this.browserProfiles = {
      get: (id, request) => call("GET", `/v1/browser/profiles/${segment(id, "id")}`, request),
      delete: (id, request) => call("DELETE", `/v1/browser/profiles/${segment(id, "id")}`, request),
    };
    this.datasets = {
      create: (definition, request) => post("/v1/datasets", definition, request),
      list: (request) => call("GET", "/v1/datasets", request),
      get: (id, request) => call("GET", `/v1/datasets/${segment(id, "id")}`, request),
      delete: (id, request) => call("DELETE", `/v1/datasets/${segment(id, "id")}`, request),
      run: (id, request) => post(`/v1/datasets/${segment(id, "id")}/run`, undefined, request),
      // The records are a file, JSON Lines or CSV, returned as its text.
      records: async (id, { run, format, ...request } = {}) => (await call("GET", `/v1/datasets/${segment(id, "id")}/records`, { ...request, query: { run, format }, raw: true })).body,
      changes: (id, { after, ...request } = {}) => call("GET", `/v1/datasets/${segment(id, "id")}/changes`, { ...request, query: { after } }),
    };
    this.published = {
      list: (request) => call("GET", "/v1/published", request),
      get: (slug, request) => call("GET", `/v1/published/${segment(slug, "slug")}`, request),
      records: async (slug, { run, format, ...request } = {}) => (await call("GET", `/v1/published/${segment(slug, "slug")}/records`, { ...request, query: { run, format }, raw: true })).body,
      changes: (slug, { after, ...request } = {}) => call("GET", `/v1/published/${segment(slug, "slug")}/changes`, { ...request, query: { after } }),
    };
    this.sources = {
      list: (request) => call("GET", "/v1/sources", request),
      get: (provider, request) => call("GET", `/v1/sources/${segment(provider, "provider")}`, request),
      find: (options, request) => post("/v1/sources/find", options, request),
      run: (options, request) => post("/v1/sources/run", options, request),
    };
    this.firehose = {
      read: ({ after, limit, domain, language, text, ...request } = {}) => call("GET", "/v1/firehose", { ...request, query: { after, limit, domain, language, text } }),
      events: ({ topic, since, limit, ...request } = {}) => call("GET", "/v1/firehose/events", { ...request, query: { topic, since, limit } }),
      backfill: (options, request) => post("/v1/firehose/backfill", options, request),
    };
  }

  /** Any route, for one this client does not name yet. */
  request(method, path, options) {
    if (typeof path !== "string" || !path.startsWith("/v1/")) throw new TypeError("path must start with /v1/");
    return this.#http.send(method, path, options);
  }

  scrape(url, options = {}, request) { return this.#http.send("POST", "/v1/scrape", { ...request, body: { ...options, url } }); }
  /** The same route as scrape, under its other name. */
  read(url, options = {}, request) { return this.#http.send("POST", "/v1/read", { ...request, body: { ...options, url } }); }
  /** Batch scrape up to 20 URLs synchronously. */
  batchScrape(urls, options = {}, request) { return this.#http.send("POST", "/v1/batch", { ...request, body: { ...options, urls, async: false } }); }
  /** Batch scrape up to 100 URLs as a background job; wait on it with waitForJob. */
  startBatchScrape(urls, options = {}, request) { return this.#http.send("POST", "/v1/batch", { ...request, body: { ...options, urls, async: true } }); }
  search(query, options = {}, request) { return this.#http.send("POST", "/v1/search", { ...request, body: { ...options, query } }); }
  map(url, options = {}, request) { return this.#http.send("POST", "/v1/map", { ...request, body: { ...options, url } }); }
  screenshot(url, options = {}, request) { return this.#http.send("POST", "/v1/screenshot", { ...request, body: { ...options, url } }); }
  pdf(url, options = {}, request) { return this.#http.send("POST", "/v1/pdf", { ...request, body: { ...options, url } }); }
  documents(url, options = {}, request) { return this.#http.send("POST", "/v1/documents", { ...request, body: { ...options, url } }); }
  product(url, options = {}, request) { return this.#http.send("POST", "/v1/product", { ...request, body: { ...options, url } }); }
  company(url, options = {}, request) { return this.#http.send("POST", "/v1/company", { ...request, body: { ...options, url } }); }
  careers(url, options = {}, request) { return this.#http.send("POST", "/v1/careers", { ...request, body: { ...options, url } }); }
  /** Verify a claim deterministically against supplied URLs or discovered pages, with verbatim citations and SHA-256 attestation. */
  verify(claim, options = {}, request) { return this.#http.send("POST", "/v1/verify", { ...request, body: { ...options, claim } }); }
  /** Discover and extract Investor Relations releases, presentations, financial reports, transcripts and webcasts. */
  ir(url, options = {}, request) { return this.#http.send("POST", "/v1/ir", { ...request, body: { ...options, url } }); }
  /** Compute a deterministic structural diff across two URLs or inline text snapshots with materiality scoring and SHA-256 attestation. */
  diff(options, request) { return this.#http.send("POST", "/v1/diff", { ...request, body: options }); }
  /** Parse a PDF, DOCX, XLSX or PPTX document (by URL or base64) into structured pages, blocks, tables, markdown and character offsets. */
  parse(options, request) { return this.#http.send("POST", "/v1/parse", { ...request, body: { ...options, async: false } }); }
  /** Parse a large document (up to 200 OCR pages) as a background job; wait on it with waitForJob. */
  startParse(options, request) { return this.#http.send("POST", "/v1/parse", { ...request, body: { ...options, async: true } }); }
  /** Build a live company digital footprint and alt-data dossier across profile, careers, IR, DNS/SaaS infra, SEC filings and news. */
  entity(domain, options = {}, request) { return this.#http.send("POST", "/v1/entity", { ...request, body: { ...options, domain } }); }
  /** Enrich an entities-by-columns table synchronously with cited cells. */
  grid(options, request) { return this.#http.send("POST", "/v1/grid", { ...request, body: { ...options, async: false } }); }
  /** Enrich an entities-by-columns table as a background job; wait on it with waitForJob. */
  startGrid(options, request) { return this.#http.send("POST", "/v1/grid", { ...request, body: { ...options, async: true } }); }

  /** Extraction, answered in this request. */
  extract(options, request) { return this.#http.send("POST", "/v1/extract", { ...request, body: { ...options, async: false } }); }
  /** Extraction as a background job; wait on it with waitForJob. */
  startExtract(options, request) { return this.#http.send("POST", "/v1/extract", { ...request, body: { ...options, async: true } }); }
  research(query, options = {}, request) { return this.#http.send("POST", "/v1/research", { ...request, body: { ...options, query, async: false, stream: false } }); }
  startResearch(query, options = {}, request) { return this.#http.send("POST", "/v1/research", { ...request, body: { ...options, query, async: true } }); }
  /** Research as it happens: each { event, data } the API streams, ending with the result. */
  async *researchStream(query, options = {}, request) {
    yield* events(await this.#http.send("POST", "/v1/research", { ...request, body: { ...options, query, stream: true }, stream: true }));
  }
  catalog(url, options = {}, request) { return this.#http.send("POST", "/v1/catalog", { ...request, body: { ...options, url, async: false } }); }
  startCatalog(url, options = {}, request) { return this.#http.send("POST", "/v1/catalog", { ...request, body: { ...options, url, async: true } }); }

  /** Starts a crawl; it runs in the background as a job. */
  startCrawl(url, options = {}, request) { return this.#http.send("POST", "/v1/crawl", { ...request, body: { ...options, url } }); }
  /** Crawls and waits for the job to finish, returning it with every page. */
  async crawl(url, options = {}, wait = {}) {
    const started = await this.startCrawl(url, options, { signal: wait.signal });
    return this.waitForJob(started.id, wait);
  }

  /** A job by id; for a crawl, offset, limit and includeContent page through its pages. */
  job(id, { offset, limit, includeContent, ...request } = {}) {
    return this.#http.send("GET", `/v1/jobs/${segment(id, "id")}`, { ...request, query: { offset, limit, includeContent } });
  }
  cancelJob(id, request) { return this.#http.send("DELETE", `/v1/jobs/${segment(id, "id")}`, request); }
  /**
   * Polls a job until it completes, fails or is cancelled, and returns it. A
   * poll is a request against the key's per-minute limit, so the default
   * interval is five seconds.
   */
  async waitForJob(id, { pollIntervalMs = 5_000, timeoutMs = 900_000, signal } = {}) {
    if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 250) throw new TypeError("pollIntervalMs must be an integer of at least 250");
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const job = await this.job(id, { signal });
      if (TERMINAL.has(job.status)) return job;
      if (Date.now() + pollIntervalMs > deadline) throw new VitnaError(`Job ${id} was still ${job.status} after ${timeoutMs} ms.`, { code: "job_wait_timeout" });
      await delay(pollIntervalMs, signal);
    }
  }
  /** A crawl's pages, a hundred to a request, as an async iterator. */
  async *crawlPages(id, { includeContent = true, signal } = {}) {
    for (let offset = 0; offset !== null && offset !== undefined;) {
      const job = await this.job(id, { offset, limit: 100, includeContent, signal });
      yield* job.pages ?? [];
      offset = job.pagination?.nextOffset;
    }
  }

  /** Connection URL and headers for Playwright, Puppeteer, or Stagehand over the Browser CDP API (/v1/browser). */
  browserConnection(options = {}) {
    if (!options || typeof options !== "object" || Array.isArray(options)) throw new TypeError("options must be an object");
    const allowed = new Set(["country", "network", "session", "profileId", "profileTtlSeconds", "byoProxy", "allowAuthPost", "allowedOrigins", "persist", "language", "timezone"]);
    const unknown = Object.keys(options).filter((key) => !allowed.has(key));
    if (unknown.length) throw new TypeError(`unknown browserConnection option(s): ${unknown.join(", ")}`);
    const { country, network, session, profileId, profileTtlSeconds, byoProxy, allowAuthPost, allowedOrigins, persist, language, timezone } = options;
    if (country !== undefined && (typeof country !== "string" || !/^[A-Z]{2}$/.test(country))) throw new TypeError("country must be two uppercase letters");
    if (network !== undefined && !["auto", "datacenter", "isp", "residential"].includes(network)) throw new TypeError("network must be auto, datacenter, isp, or residential");
    if (session !== undefined && (typeof session !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(session))) throw new TypeError("session must be 1 to 64 letters, numbers, underscores, or hyphens");
    if (profileId !== undefined && (typeof profileId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(profileId))) throw new TypeError("profileId must be 1 to 64 letters, numbers, underscores, or hyphens");
    if (profileId !== undefined && session !== undefined && session !== profileId) throw new TypeError("provide profileId or session, not conflicting identifiers");
    if (profileTtlSeconds !== undefined) {
      if (profileId === undefined) throw new TypeError("profileTtlSeconds requires profileId");
      if (!Number.isSafeInteger(profileTtlSeconds) || profileTtlSeconds < 1 || profileTtlSeconds > 604_800) throw new TypeError("profileTtlSeconds must be an integer from 1 to 604800");
    }
    if (persist !== undefined && typeof persist !== "boolean") throw new TypeError("persist must be a boolean");
    if (persist === true && !session && !profileId) throw new TypeError("persist requires a session or profileId");
    if (persist === false && profileId !== undefined) throw new TypeError("profileId always persists state and cannot be combined with persist: false");
    if (byoProxy !== undefined) {
      if (typeof byoProxy !== "string" || !byoProxy.trim() || byoProxy.length > 2048 || /\p{Cc}/u.test(byoProxy)) throw new TypeError("byoProxy must be a valid http(s) proxy URL");
      let parsedProxy;
      try { parsedProxy = new URL(byoProxy.trim()); } catch { throw new TypeError("byoProxy must be a valid http(s) proxy URL"); }
      if (!["http:", "https:"].includes(parsedProxy.protocol) || !parsedProxy.hostname) throw new TypeError("byoProxy must be an http(s) proxy URL");
      if (country !== undefined || (network !== undefined && network !== "auto")) throw new TypeError("byoProxy cannot be combined with country or managed network routing");
    }
    if (allowAuthPost !== undefined && typeof allowAuthPost !== "boolean") throw new TypeError("allowAuthPost must be a boolean");
    let normalizedOrigins;
    if (allowAuthPost === true) {
      if (!Array.isArray(allowedOrigins) || !allowedOrigins.length || allowedOrigins.length > 20) throw new TypeError("allowAuthPost: true requires allowedOrigins with 1 to 20 HTTPS origins");
      normalizedOrigins = [...new Set(allowedOrigins.map((entry) => {
        if (typeof entry !== "string" || !entry.trim()) throw new TypeError("allowedOrigins entries must be HTTPS origins");
        let parsed;
        try { parsed = new URL(entry.trim()); } catch { throw new TypeError("allowedOrigins entries must be HTTPS origins"); }
        if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) throw new TypeError("allowedOrigins entries must be bare https:// origins");
        return parsed.origin;
      }))];
    } else if (allowedOrigins !== undefined) {
      throw new TypeError("allowedOrigins requires allowAuthPost: true");
    }
    if (language !== undefined && (typeof language !== "string" || !language || language.length > 35 || !/^[A-Za-z0-9-]+$/.test(language))) throw new TypeError("language must be a BCP 47 language tag");
    if (timezone !== undefined && (typeof timezone !== "string" || !timezone || timezone.length > 64 || !/^[A-Za-z0-9_./+-]+$/.test(timezone))) throw new TypeError("timezone must be an IANA timezone name");
    return this.#http.wsConnection(
      "/v1/browser",
      {
        country,
        network,
        session,
        profileId,
        profileTtlSeconds,
        allowAuthPost: allowAuthPost === undefined ? undefined : String(allowAuthPost),
        allowedOrigins: normalizedOrigins ? normalizedOrigins.join(",") : undefined,
        persist: persist === undefined ? undefined : String(persist),
        language,
        timezone,
      },
      // Carry byoProxy in an explicit header so credentials never appear in URLs.
      byoProxy !== undefined ? { "x-vitna-byo-proxy": byoProxy.trim() } : {},
    );
  }

  /** Returns the authenticated WebSocket URL for /v1/browser. */
  browserWsUrl(options = {}) {
    return this.browserConnection(options).url;
  }

  /**
   * One-line CDP browser connection helper for Playwright, Puppeteer, and Stagehand.
   * Pass `driver: "playwright" | "puppeteer" | "stagehand"` (default "playwright")
   * and optional pre-imported module via `playwright`, `puppeteer`, or `stagehand`.
   */
  async connectBrowser({ driver = "playwright", playwright, puppeteer, stagehand, cdpOptions = {}, ...connectionOptions } = {}) {
    if (!["playwright", "puppeteer", "stagehand"].includes(driver)) {
      throw new TypeError("driver must be playwright, puppeteer, or stagehand");
    }
    if (!cdpOptions || typeof cdpOptions !== "object" || Array.isArray(cdpOptions)) {
      throw new TypeError("cdpOptions must be an object");
    }
    const connection = this.browserConnection(connectionOptions);
    const loadOptionalPeer = (specifier) => import(/* @vite-ignore */ specifier);
    if (driver === "playwright") {
      let pw = playwright;
      if (!pw) {
        try { pw = await loadOptionalPeer("playwright-core"); }
        catch {
          try { pw = await loadOptionalPeer("playwright"); }
          catch (cause) { throw new VitnaError("Playwright is not installed. Install playwright-core or pass { playwright }.", { code: "driver_not_installed", cause }); }
        }
      }
      const connector = typeof pw?.chromium?.connectOverCDP === "function"
        ? pw.chromium.connectOverCDP.bind(pw.chromium)
        : typeof pw?.default?.chromium?.connectOverCDP === "function"
          ? pw.default.chromium.connectOverCDP.bind(pw.default.chromium)
          : typeof pw?.connectOverCDP === "function"
            ? pw.connectOverCDP.bind(pw)
            : null;
      if (!connector) throw new TypeError("playwright must provide chromium.connectOverCDP or connectOverCDP");
      return connector(connection.url, { ...cdpOptions, headers: { ...(cdpOptions.headers ?? {}), ...connection.headers } });
    }
    if (driver === "puppeteer") {
      let pptr = puppeteer;
      if (!pptr) {
        try { pptr = await loadOptionalPeer("puppeteer-core"); }
        catch {
          try { pptr = await loadOptionalPeer("puppeteer"); }
          catch (cause) { throw new VitnaError("Puppeteer is not installed. Install puppeteer-core or pass { puppeteer }.", { code: "driver_not_installed", cause }); }
        }
      }
      const target = typeof pptr?.connect === "function" ? pptr : pptr?.default;
      if (typeof target?.connect !== "function") throw new TypeError("puppeteer must provide connect()");
      return target.connect({
        ...cdpOptions,
        browserWSEndpoint: connection.url,
        headers: { ...(cdpOptions.headers ?? {}), ...connection.headers },
      });
    }
    let sh = stagehand;
    if (!sh) {
      try { sh = await loadOptionalPeer("@browserbasehq/stagehand"); }
      catch (cause) { throw new VitnaError("Stagehand is not installed. Install @browserbasehq/stagehand or pass { stagehand }.", { code: "driver_not_installed", cause }); }
    }
    if (typeof sh?.create === "function") {
      return sh.create({ ...cdpOptions, cdpUrl: connection.url, wsUrl: connection.url, headers: { ...(cdpOptions.headers ?? {}), ...connection.headers } });
    }
    const StagehandCtor = typeof sh === "function" ? sh : typeof sh?.Stagehand === "function" ? sh.Stagehand : typeof sh?.default === "function" ? sh.default : null;
    if (!StagehandCtor) throw new TypeError("stagehand must be a Stagehand constructor or module exporting Stagehand");
    const instance = new StagehandCtor({
      env: "LOCAL",
      ...cdpOptions,
      localBrowserLaunchOptions: {
        ...(cdpOptions.localBrowserLaunchOptions ?? {}),
        cdpUrl: connection.url,
        headers: { ...(cdpOptions.localBrowserLaunchOptions?.headers ?? {}), ...connection.headers },
      },
    });
    if (typeof instance.init === "function") await instance.init();
    return instance;
  }

  /** Clears a persistent browser session. */
  clearSession(session, request) { return this.#http.send("DELETE", `/v1/sessions/${segment(session, "session")}`, request); }
  status(request) { return this.#http.send("GET", "/v1/status", request); }
  usage(request) { return this.#http.send("GET", "/v1/usage", request); }
}

/** The account routes, which take the account owner's token rather than an API key. */
export class VitnaAccount {
  #http;
  constructor({ ownerToken, baseUrl = DEFAULT_BASE_URL, fetch = globalThis.fetch?.bind(globalThis), maxRetries = 2, timeoutMs = 60_000 } = {}) {
    this.#http = new Transport({ token: ownerToken, baseUrl, fetch, maxRetries, timeoutMs });
    this.keys = {
      list: (request) => this.#http.send("GET", "/v1/keys", request),
      create: (options = {}, request) => this.#http.send("POST", "/v1/keys", { ...request, body: options }),
      revoke: (id, request) => this.#http.send("DELETE", `/v1/keys/${segment(id, "id")}`, request),
      rotate: (id, options = {}, request) => this.#http.send("POST", `/v1/keys/${segment(id, "id")}/rotate`, { ...request, body: options }),
    };
  }

  /** Turns an activation token into an account; needs no credential of its own. */
  static async activate({ activationToken, label, baseUrl = DEFAULT_BASE_URL, fetch = globalThis.fetch?.bind(globalThis), signal } = {}) {
    const http = new Transport({ token: null, baseUrl, fetch, maxRetries: 0, timeoutMs: 60_000 });
    return http.send("POST", "/v1/accounts/activate", { body: { activationToken, ...(label === undefined ? {} : { label }) }, signal });
  }

  account(request) { return this.#http.send("GET", "/v1/account", request); }
  rotateOwnerToken(request) { return this.#http.send("POST", "/v1/account/rotate", { ...request, body: {} }); }
  /** The usage statement for one month, such as "2026-10". */
  invoice(month, request) {
    if (!/^\d{4}-\d{2}$/.test(month)) throw new TypeError("month must look like 2026-10");
    return this.#http.send("GET", `/v1/invoices/${month}`, request);
  }
}

const laneName = (value, fallback, name) => {
  const lane = value ?? fallback;
  if (typeof lane !== "string" || !lane || lane.length > 200 || /\p{Cc}/u.test(lane)) throw new TypeError(`model.${name} must be a lane or model name of 1 to 200 characters`);
  return lane;
};

/** The caller's chat completions endpoint and the two lanes answer() calls on it. */
function readModel(model, fetch) {
  if (!model || typeof model !== "object") throw new TypeError("model is required: { url } of an OpenAI-compatible chat completions endpoint, such as your vitna-runtime");
  let url;
  try { url = new URL(model.url); } catch { throw new TypeError("model.url must be an http(s) URL"); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new TypeError("model.url must be an http(s) URL without credentials");
  if (model.apiKey !== undefined && (typeof model.apiKey !== "string" || !model.apiKey)) throw new TypeError("model.apiKey must be a non-empty string");
  const maxTokens = model.maxTokens ?? 800, timeoutMs = model.timeoutMs ?? 120_000;
  if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 16_000) throw new TypeError("model.maxTokens must be an integer from 1 to 16000");
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new TypeError("model.timeoutMs must be a positive integer");
  const call = model.fetch ?? fetch;
  if (typeof call !== "function") throw new TypeError("fetch is not available; pass one as model.fetch");
  return { url: url.href, apiKey: model.apiKey, answer: laneName(model.answer, "vitna/search-answer", "answer"), plan: laneName(model.plan, "vitna/search-plan", "plan"),
    maxTokens, timeoutMs, fetch: call };
}

/** Vitna Search, at its own host. It takes a search key or the org's platform key. */
export class VitnaSearch {
  #http; #fetch;
  constructor({ apiKey = searchEnvironmentKey(), baseUrl = DEFAULT_SEARCH_URL, fetch = globalThis.fetch?.bind(globalThis), maxRetries = 2, timeoutMs = 60_000 } = {}) {
    this.#http = new Transport({ token: apiKey, baseUrl, fetch, maxRetries, timeoutMs, keyHint: "VITNA_SEARCH_KEY or VITNA_KEY" });
    this.#fetch = fetch;
  }

  /** Any route, for one this client does not name yet. */
  request(method, path, options) {
    if (typeof path !== "string" || !path.startsWith("/v1/")) throw new TypeError("path must start with /v1/");
    return this.#http.send(method, path, options);
  }

  search(query, options = {}, request) { return this.#http.send("POST", "/v1/search", { ...request, body: { ...options, query } }); }
  /** Nearest indexed pages by vector similarity for an already-indexed URL. */
  similar(url, options = {}, request) { return this.#http.send("POST", "/v1/similar", { ...request, body: { ...options, url } }); }
  /** Stored text for a URL search returned; nothing is fetched live. */
  extract(url, options = {}, request) { return this.#http.send("POST", "/v1/extract", { ...request, body: { ...options, url } }); }
  /** Batch-hydrate stored index text and optional bounded livecrawl, highlights, excerpts, or summaries for 1 to 20 URLs. */
  contents(urls, options = {}, request) { return this.#http.send("POST", "/v1/contents", { ...request, body: { ...options, urls } }); }
  /** Verbatim passages from indexed pages, with code-point offsets: the evidence answer() writes from. */
  research(query, options = {}, request) { return this.#http.send("POST", "/v1/research", { ...request, body: { ...options, query } }); }
  /** Grounded answer via POST /v1/answer (extractive zero-LLM, operator model, or per-request BYOK via request.llm). */
  synthesizeAnswer(query, options = {}, request) { return this.#http.send("POST", "/v1/answer", { ...request, body: { ...options, query, stream: false } }); }
  /** Streaming grounded answer via POST /v1/answer (SSE frames: started, sources, delta, grounding, completed). */
  async *synthesizeAnswerStream(query, options = {}, request) {
    yield* events(await this.#http.send("POST", "/v1/answer", { ...request, body: { ...options, query, stream: true }, stream: true }));
  }
  /** A coverage-expansion job a search or research request queued. */
  job(id, request) { return this.#http.send("GET", `/v1/search/jobs/${segment(id, "id")}`, request); }
  /** Google or Bing results, captured by Vitna. Returns HTML text when format is "html". */
  serp(query, options = {}, request) { return this.#http.send("POST", "/v1/serp", { ...request, body: { ...options, query }, acceptHtml: true }); }
  /** Bing SERP results on the dedicated /v1/serp/bing endpoint. */
  serpBing(query, options = {}, request) { return this.#http.send("POST", "/v1/serp/bing", { ...request, body: { ...options, query }, acceptHtml: true }); }
  /** URL-based SERP compatibility request on POST /request. */
  serpUrl(url, options = {}, request) { return this.#http.send("POST", "/request", { ...request, body: { ...options, url }, acceptHtml: true }); }
  startSerpCollection(query, options = {}, request) { return this.#http.send("POST", "/v1/serp/jobs", { ...request, body: { ...options, query } }); }
  /** Submit an async bulk SERP batch job (1 to 1,000 queries) on POST /v1/serp/batch. */
  startSerpBatch(queries, options = {}, request) { return this.#http.send("POST", "/v1/serp/batch", { ...request, body: { ...options, queries } }); }
  serpJob(id, { offset, limit, includeResults, ...request } = {}) {
    const query = offset !== undefined || limit !== undefined || includeResults !== undefined
      ? { offset, limit, includeResults }
      : undefined;
    return this.#http.send("GET", `/v1/serp/jobs/${segment(id, "id")}`, { ...request, ...(query ? { query } : {}) });
  }
  cancelSerpJob(id, request) { return this.#http.send("DELETE", `/v1/serp/jobs/${segment(id, "id")}`, request); }
  async waitForSerpJob(id, { pollIntervalMs = 2_000, timeoutMs = 360_000, signal } = {}) {
    if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 250) throw new TypeError("pollIntervalMs must be an integer of at least 250");
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const response = await this.serpJob(id, { signal });
      if (SERP_TERMINAL.has(response?.job?.status)) return response;
      if (Date.now() + pollIntervalMs > deadline) throw new VitnaError(`SERP job ${id} was still ${response?.job?.status ?? "running"} after ${timeoutMs} ms.`, { code: "job_wait_timeout" });
      await delay(pollIntervalMs, signal);
    }
  }
  status(request) { return this.#http.send("GET", "/v1/status", request); }
  indexes(request) { return this.#http.send("GET", "/v1/indexes", request); }

  /**
   * A grounded answer. Search returns verbatim passages, the caller's own
   * model endpoint (its vitna-runtime, or any OpenAI-compatible one) writes
   * from them alone, and every sentence is checked against the passages it
   * cites; only supported sentences reach `answer`. No prompt reaches Vitna:
   * Search receives the question and planned queries, as any search does.
   */
  async answer(question, { model, plan = false, maxSources, maxCharacters, domains, excludeDomains, maxAgeDays, signal } = {}) {
    if (typeof question !== "string" || !question.trim() || question.length > 1_000 || /\p{Cc}/u.test(question)) throw new TypeError("question must be 1 to 1,000 characters without control characters");
    const lanes = readModel(model, this.#fetch);
    const planned = plan === false ? 0 : plan === true ? MAX_PLANNED_QUERIES : plan?.maxQueries;
    if (!Number.isSafeInteger(planned) || planned < 0 || planned > MAX_PLANNED_QUERIES) throw new TypeError(`plan must be a boolean or { maxQueries } from 1 to ${MAX_PLANNED_QUERIES}`);
    const asked = question.trim(), started = Date.now();
    const filters = Object.fromEntries(Object.entries({ maxSources, maxCharacters, domains, excludeDomains, maxAgeDays }).filter(([, value]) => value !== undefined));
    const calls = [];
    const queries = [asked];
    if (planned) queries.push(...parsePlan(await this.#complete(lanes, lanes.plan, planMessages(asked, planned), calls, signal), asked, planned));
    const packs = [];
    for (const query of queries) packs.push(await this.research(query, filters, { signal }));
    const evidence = mergeEvidence(packs);
    // With nothing quoted there is nothing to write from, so the answering lane is not called.
    const reply = evidence.citations.length ? await this.#complete(lanes, lanes.answer, answerMessages(asked, evidence), calls, signal) : INSUFFICIENT_EVIDENCE;
    let verified;
    try { verified = verifyAnswer(evidence, reply); }
    catch (error) { throw new VitnaError(`The model's answer could not be checked: ${error.message}`, { code: typeof error?.code === "string" ? error.code : "grounding_failed", cause: error }); }
    const reported = (field) => calls.every((call) => typeof call.usage?.[field] === "number") ? calls.reduce((sum, call) => sum + call.usage[field], 0) : null;
    return {
      // With no supported claim there is no answer, even where a heading survived.
      question: asked, answer: verified.coverage.status === "insufficient" ? null : verified.supportedText,
      segments: verified.segments, coverage: verified.coverage, queries, evidence,
      generation: { lanes: { answer: lanes.answer, ...(planned ? { plan: lanes.plan } : {}) }, calls: calls.map(({ lane, model: name, id }) => ({ lane, model: name, id })),
        usage: { promptTokens: reported("prompt_tokens"), completionTokens: reported("completion_tokens"), costUsd: reported("cost") } },
      meta: { requestIds: packs.map((pack) => pack?.meta?.requestId).filter((id) => typeof id === "string"), latencyMs: Date.now() - started,
        expansions: packs.map((pack) => pack?.meta?.expansion).filter(Boolean) },
    };
  }

  /** One non-streaming chat completion on the caller's endpoint; its text, with the call recorded. */
  async #complete(lanes, lane, messages, calls, signal) {
    const bounded = anySignal([AbortSignal.timeout(lanes.timeoutMs), ...(signal ? [signal] : [])]);
    let response;
    try {
      response = await lanes.fetch(lanes.url, { method: "POST", signal: bounded,
        headers: { "content-type": "application/json", accept: "application/json", ...(lanes.apiKey ? { authorization: `Bearer ${lanes.apiKey}` } : {}) },
        body: JSON.stringify({ model: lane, messages, temperature: 0, max_tokens: lanes.maxTokens, stream: false }) });
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      throw new VitnaError(bounded.aborted ? `The model endpoint did not answer within ${lanes.timeoutMs} ms.` : "The model endpoint could not be reached.", { code: bounded.aborted ? "model_timeout" : "model_unreachable", cause: error });
    }
    let body;
    try { body = JSON.parse(await response.text()); } catch { body = undefined; }
    if (!response.ok) {
      const detail = typeof body?.error?.message === "string" ? `: ${body.error.message}` : ".";
      throw new VitnaError(`The model endpoint answered HTTP ${response.status} for ${lane}${detail}`, { status: response.status, code: "model_error" });
    }
    const content = body?.choices?.[0]?.message?.content;
    if (typeof content !== "string") throw new VitnaError(`The model endpoint returned no message for ${lane}.`, { code: "model_invalid_response" });
    calls.push({ lane, model: typeof body.model === "string" ? body.model : null, id: typeof body.id === "string" ? body.id : null, usage: body.usage });
    return content;
  }
}

/** Vitna Unblocker, at its own host. It takes an Unblocker key or the org's platform key. */
export class VitnaUnblocker {
  #http;
  constructor({ apiKey = unblockerEnvironmentKey(), baseUrl = DEFAULT_UNBLOCKER_URL, fetch = globalThis.fetch?.bind(globalThis), maxRetries = 2, timeoutMs = 60_000 } = {}) {
    this.#http = new Transport({ token: apiKey, baseUrl, fetch, maxRetries, timeoutMs, keyHint: "VITNA_UNBLOCK_KEY or VITNA_KEY" });
  }

  /** Any route under /v1/, for one this client does not name yet. */
  request(method, path, options) {
    if (typeof path !== "string" || !path.startsWith("/v1/")) throw new TypeError("path must start with /v1/");
    return this.#http.send(method, path, options);
  }

  /** Renders or fetches a public HTTPS page with challenge classification and adaptive tier routing. */
  unblock(url, options = {}, request) { return this.#http.send("POST", "/v1/unblock", { ...request, body: { ...options, url } }); }
  /** Clears a persistent browser session. */
  clearSession(session, request) { return this.#http.send("DELETE", `/v1/sessions/${segment(session, "session")}`, request); }
  /** Service limits, client usage, browser capabilities, and rolling 5m SLO summary. */
  status(request) { return this.#http.send("GET", "/v1/status", request); }
}

/** Build the authenticated WebSocket URL for Vitna's Browser CDP API (/v1/browser). */
export function browserWsUrl({ apiKey, baseUrl, client, ...options } = {}) {
  const target = client ?? new Vitna({ apiKey, baseUrl });
  return target.browserWsUrl(options);
}

/** One-line Playwright, Puppeteer, or Stagehand connection helper for Vitna's Browser CDP API. */
export function connectBrowser({ apiKey, baseUrl, client, ...options } = {}) {
  const target = client ?? new Vitna({ apiKey, baseUrl });
  return target.connectBrowser(options);
}

/**
 * Vitna's public, signed AI infrastructure intelligence and Witness API
 * (`https://vitna.ai/api/v1`). Keyless by default for all public market tapes,
 * spreads, attestations, proofs, quote checks, and invoice reconciliation.
 */
export class VitnaIntelligence {
  #http;
  constructor({ apiKey = null, baseUrl = DEFAULT_INTELLIGENCE_URL, fetch = globalThis.fetch?.bind(globalThis), maxRetries = 2, timeoutMs = 30_000 } = {}) {
    this.#http = new Transport({ token: apiKey ?? null, baseUrl, fetch, maxRetries, timeoutMs, keyHint: "VITNA_KEY" });
  }

  /** Any route under /api/v1/, for endpoints not named by a method yet. */
  request(method, path, options) {
    if (typeof path !== "string" || !path.startsWith("/api/v1/")) throw new TypeError("path must start with /api/v1/");
    return this.#http.send(method, path, options);
  }

  markets(request) { return this.#http.send("GET", "/api/v1/markets", request); }
  tape(componentClass, { currency, provider, model, ...request } = {}) {
    return this.#http.send("GET", `/api/v1/markets/${segment(componentClass, "componentClass")}/tape`, { ...request, query: { currency, provider, model } });
  }
  spreads(componentClass, product, { currency, ...request } = {}) {
    return this.#http.send("GET", `/api/v1/spreads/${segment(componentClass, "componentClass")}/${segment(product, "product")}`, { ...request, query: { currency } });
  }
  skuHistory(slug, { since, until, currency, ...request } = {}) {
    return this.#http.send("GET", `/api/v1/skus/${segment(slug, "slug")}/history`, { ...request, query: { since, until, currency } });
  }
  snapshot(request) { return this.#http.send("GET", "/api/v1/snapshot", request); }
  rates(request) { return this.#http.send("GET", "/api/v1/rates", request); }
  providers(request) { return this.#http.send("GET", "/api/v1/providers", request); }
  provider(id, request) { return this.#http.send("GET", `/api/v1/providers/${segment(id, "id")}`, request); }
  terms(request) { return this.#http.send("GET", "/api/v1/terms", request); }
  providerTerms(id, request) { return this.#http.send("GET", `/api/v1/providers/${segment(id, "id")}/terms`, request); }
  litellmModelPrices(request) { return this.#http.send("GET", "/api/v1/gateways/litellm/model-prices.json", request); }
  events({ kind, provider, class: componentClass, since, limit, ...request } = {}) {
    return this.#http.send("GET", "/api/v1/events", { ...request, query: { kind, provider, class: componentClass, since, limit } });
  }
  switchedOff({ model, provider, ...request } = {}) {
    return this.#http.send("GET", "/api/v1/switched-off", { ...request, query: { model, provider } });
  }
  attestations(request) { return this.#http.send("GET", "/api/v1/attestations", request); }
  proof(observationId, request) { return this.#http.send("GET", `/api/v1/observations/${segment(String(observationId), "observationId")}/proof`, request); }
  citation(observationId, request) { return this.#http.send("GET", `/api/v1/citations/${segment(String(observationId), "observationId")}`, request); }
  evidence(sha256, request) { return this.#http.send("GET", `/api/v1/evidence/${segment(sha256, "sha256")}`, request); }
  keys(request) { return this.#http.send("GET", "/api/v1/keys", request); }
  quoteCheck(payload, request) { return this.#http.send("POST", "/api/v1/quote-check", { ...request, body: payload }); }
  reconcile(payload, request) { return this.#http.send("POST", "/api/v1/reconcile", { ...request, body: payload }); }
  decide(payload, request) { return this.#http.send("POST", "/api/v1/decide", { ...request, body: payload }); }
  health(request) { return this.#http.send("GET", "/api/v1/health", request); }
  sourcesHealth(request) { return this.#http.send("GET", "/api/v1/sources/health", request); }
}

/**
 * Create a unified Vitna client suite (`web`, `search`, `unblocker`, and
 * keyless `intelligence`) sharing one platform key (`vitna_key_...`) and fetch
 * transport. Hosted service clients instantiate lazily on first access so
 * keyless intelligence calls work with zero credentials configured.
 */
export function createVitna({
  apiKey,
  webKey,
  searchKey,
  unblockerKey,
  baseUrl,
  webBaseUrl,
  searchBaseUrl = DEFAULT_SEARCH_URL,
  unblockerBaseUrl = DEFAULT_UNBLOCKER_URL,
  intelligenceBaseUrl = DEFAULT_INTELLIGENCE_URL,
  fetch = globalThis.fetch?.bind(globalThis),
  maxRetries = 2,
  timeoutMs,
} = {}) {
  let webClient;
  let searchClient;
  let unblockerClient;
  const intelligence = new VitnaIntelligence({
    apiKey: apiKey ?? null,
    baseUrl: intelligenceBaseUrl,
    fetch,
    maxRetries,
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  });
  return {
    intelligence,
    get web() {
      webClient ??= new Vitna({
        apiKey: webKey ?? apiKey,
        baseUrl: webBaseUrl ?? baseUrl ?? DEFAULT_BASE_URL,
        fetch,
        maxRetries,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });
      return webClient;
    },
    get search() {
      searchClient ??= new VitnaSearch({
        apiKey: searchKey ?? apiKey,
        baseUrl: searchBaseUrl,
        fetch,
        maxRetries,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });
      return searchClient;
    },
    get unblocker() {
      unblockerClient ??= new VitnaUnblocker({
        apiKey: unblockerKey ?? apiKey,
        baseUrl: unblockerBaseUrl,
        fetch,
        maxRetries,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });
      return unblockerClient;
    },
  };
}
