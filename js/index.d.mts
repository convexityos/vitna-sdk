// Types for the Vitna Web API and Vitna Search clients (index.mjs). The Web
// API's option interfaces name exactly the fields each route accepts:
// tests/sdk-js.test.mjs compares them with the API's own contract
// (platform/web/contract.mjs, WEB_FIELDS). tests/sdk-js-search.test.mjs holds
// the Search types to the Search service.

export declare const DEFAULT_BASE_URL: "https://web.vitna.ai";
export declare const DEFAULT_SEARCH_URL: "https://search.vitna.ai";
export declare const DEFAULT_UNBLOCKER_URL: "https://unblock.vitna.ai";
export declare const DEFAULT_INTELLIGENCE_URL: "https://vitna.ai";

export interface ClientOptions {
  /** A Web API key (`vitna_web_...`) or unified org platform key (`vitna_key_...`). Defaults to VITNA_WEB_KEY or VITNA_KEY. */
  apiKey?: string;
  /** Defaults to https://web.vitna.ai. */
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Retries of a 429, and of a GET or DELETE after a network failure or a 502, 503 or 504. Default 2. */
  maxRetries?: number;
  /** Per request, in milliseconds. Default 120,000. */
  timeoutMs?: number;
}

export type ByokLlmProvider = "openai" | "openrouter" | "together" | "groq" | "fireworks" | "deepseek" | "xai";

/** Optional per-request BYOK OpenAI-compatible model headers (sent per request, never stored or logged). */
export interface ByokLlmConfig {
  provider?: ByokLlmProvider;
  url?: string;
  model: string;
  apiKey: string;
}

/** Settings for one call. */
export interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Optional per-request BYOK LLM model headers (`x-vitna-llm-*`). */
  llm?: ByokLlmConfig;
}

export interface OcrMeta { used: boolean; engine: string | null; pages: number; structured?: boolean }
export interface ProposedSelector {
  selector: string;
  attribute?: string;
  list: boolean;
  basis: string;
  source: "jsonld+dom" | "dom";
  previousSelector?: string;
}
export interface RecipeMeta {
  id: string;
  scope: "builtin" | "user";
  version?: number;
  driftDetected: boolean;
  missingFields: string[];
  healed: boolean;
  healedFields?: string[];
  proposedSelectors?: Record<string, ProposedSelector>;
  mutated: false;
}
export interface Meta { requestId: string; durationMs: number; document?: { ocr: OcrMeta }; recipe?: RecipeMeta }

/** The step of a browser action sequence a failure stopped at, counted from 0. */
export interface FailedAction { index: number; type: BrowserAction["type"] | OutputAction["type"] }

export declare class VitnaError extends Error {
  readonly name: "VitnaError";
  /** The HTTP status, or null when no response arrived. */
  readonly status: number | null;
  /** The API's error code, such as `destination_blocked`, or `network_error`, `client_timeout`, `job_wait_timeout`. */
  readonly code: string;
  readonly requestId: string | null;
  /** Seconds, from a 429's Retry-After. */
  readonly retryAfter: number | null;
  readonly action?: FailedAction;
  readonly upstreamStatusCode?: number;
}

// ---- Shared request fields ----

export type BrowserAction =
  | { type: "scroll"; y: number; x?: number }
  | { type: "scroll"; direction: "up" | "down"; selector?: string }
  | { type: "wait"; milliseconds: number }
  | { type: "wait"; selector: string }
  | { type: "click"; selector: string; all?: boolean }
  | { type: "write"; text: string; selector?: string }
  | { type: "press"; key: string };

/** Steps that capture the page partway through a sequence: /v1/read and /v1/scrape only. */
export type OutputAction =
  | { type: "screenshot"; fullPage?: boolean; format?: "png" | "jpeg" }
  | { type: "scrape" };

export type PiiKind = "email" | "phone" | "card" | "iban" | "ssn" | "ip";
/** `true` takes out every kind; a list takes out those. */
export type Redaction = true | PiiKind[];
/** `scan` reports what could steer a model reading the page; `strip` also removes invisible characters from `content`. */
export type InjectionMode = "scan" | "strip";
export type OcrMode = "off" | "auto" | "force";
/** `true` renders in a browser, `false` skips JS, `"auto"` tries HTTP/2 first and escalates to Chromium on SPA shells or blocks. */
export type RenderMode = boolean | "auto";

/** How a page is fetched and rendered. */
export interface PageControls<Action = BrowserAction> {
  /** Execute the page's JavaScript. Default true. */
  render?: RenderMode;
  /** A CSS selector the page must show before it is read. */
  waitFor?: string;
  /** 1,000 to 60,000. Default 30,000. */
  timeoutMs?: number;
  /** 0 to 2. */
  retries?: number;
  /** Two uppercase letters, for a configured proxy route serving that country. */
  country?: string;
  /** Sticky proxy selection, and the name a persistent session is kept under. */
  session?: string;
  /** A BCP 47 locale, such as `en-US`. */
  language?: string;
  viewport?: { width: number; height: number };
  /** Only `accept-language` and `dnt`. */
  headers?: { "accept-language"?: string; dnt?: "0" | "1" };
  network?: "auto" | "datacenter" | "isp" | "residential";
  /** Keep cookies and local storage under `session`. */
  persistSession?: boolean;
  /** Up to 50 steps, run before the page is read. */
  actions?: Action[];
  /** Permit up to 10 bounded same-origin form or fetch POST requests while executing `actions`. Default false. */
  allowFormPost?: boolean;
  /** Opt-in authenticated POST requests restricted to explicit public HTTPS `allowedOrigins`. Default false. */
  allowAuthPost?: boolean;
  /** Explicit public HTTPS origins permitted when `allowAuthPost: true`. */
  allowedOrigins?: string[];
}

/** Where a map, a crawl or a multi-page extraction may go. */
export interface Discovery {
  maxPages?: number;
  maxDepth?: number;
  maxBreadth?: number;
  includePaths?: string[];
  excludePaths?: string[];
  /** Match includePaths and excludePaths as substrings (default) or regular expressions. */
  pathMatch?: "substring" | "regex";
  /** Follow links anywhere on the starting host (default true); false scopes under the seed path prefix. */
  crawlEntireDomain?: boolean;
  includeSubdomains?: boolean;
  allowedDomains?: string[];
  sitemap?: "skip" | "include" | "only";
  sitemapUrls?: string[];
  maxSitemaps?: number;
  /** Discover pages through the configured search backend. */
  searchQuery?: string;
  searchLimit?: number;
  /** Concurrent page reads within a map or crawl (1 to 64). */
  maxConcurrency?: number;
  /** Polite delay in milliseconds between requests (0 to 30,000; forces concurrency 1). */
  delayMs?: number;
  /** Fetch and honor the site's robots.txt Allow/Disallow and Crawl-delay rules (default false). */
  respectRobotsTxt?: boolean;
}

/** A JSON Schema for extracted data: object, array, string, number, integer and boolean, with nullable unions. */
export type JsonSchema = { [keyword: string]: unknown };
/** Field names mapped to CSS selectors, or to a selector and the attribute to read. */
export type Selectors = Record<string, string | { selector: string; attribute?: string }>;

export interface Extraction {
  schema?: JsonSchema;
  selectors?: Selectors;
  /** An instruction to the operator's language model, up to 10,000 characters. */
  prompt?: string;
}

/** Selected verbatim passages from a page: `true` for a 1,000-character budget, or up to 4,000 with an optional `query`. */
export type HighlightsOption = boolean | { query?: string; maxCharacters?: number };

/** Suppression gate for noisy page monitors: `true` for a 5% token-change threshold, or custom ratio / language-model `prompt`. */
export type MeaningfulChangeOption = boolean | { minChangedRatio?: number; prompt?: string };

/** Live scrape options applied to each hit returned by `POST /v1/search`. */
export interface SearchScrapeOptions {
  format?: "markdown" | "text" | "html";
  /** 1 to 100,000. Default 20,000. */
  maxCharacters?: number;
  /** Extract only the main content (true by default); false keeps header, nav, aside, and footer chrome. */
  onlyMainContent?: boolean;
  /** Keep only elements matching these CSS selectors (1 to 20). */
  includeTags?: string[];
  /** Omit elements matching these CSS selectors (1 to 20). */
  excludeTags?: string[];
  render?: RenderMode;
  waitFor?: string;
  timeoutMs?: number;
  retries?: number;
  country?: string;
  session?: string;
  language?: string;
  viewport?: { width: number; height: number };
  headers?: { "accept-language"?: string; dnt?: "0" | "1" };
  injection?: InjectionMode;
  redact?: Redaction;
  highlights?: HighlightsOption;
  summary?: boolean | { query?: string; maxCharacters?: number };
  question?: string;
  extract?: Extraction;
}

/** Background-job delivery. */
export interface JobDelivery {
  /** Up to 600,000 milliseconds. */
  jobTimeoutMs?: number;
  /** Called when the job finishes. */
  webhookUrl?: string;
}

// ---- Options per route ----

/** Read and scrape also take screenshot and scrape steps, returned as `actions`. */
export interface ScrapeOptions extends PageControls<BrowserAction | OutputAction> {
  format?: "markdown" | "text" | "html";
  /** 1 to 1,000,000. Default 100,000. */
  maxCharacters?: number;
  /** Extract only the main content (true by default); false keeps header, nav, aside, and footer chrome. */
  onlyMainContent?: boolean;
  /** Keep only elements matching these CSS selectors (1 to 20). */
  includeTags?: string[];
  /** Omit elements matching these CSS selectors (1 to 20). */
  excludeTags?: string[];
  /** Extract data from the same render; adds `data` to the result. */
  extract?: Extraction;
  /** Return ranked verbatim passages from the page. */
  highlights?: HighlightsOption;
  /** Summarize the page (LLM when configured/BYOK, extractive fallback otherwise). */
  summary?: boolean | { query?: string; maxCharacters?: number };
  /** Answer one question grounded in the rendered page, up to 1,000 characters. */
  question?: string;
  injection?: InjectionMode;
  /** Takes personal data out of the response, counted in `redacted`. */
  redact?: Redaction;
  /** Self-hosted OCR fallback for scanned PDFs ("off", "auto", or "force"). */
  ocr?: OcrMode;
}

export type BatchScrapeOptions = ScrapeOptions;
export type StartBatchScrapeOptions = BatchScrapeOptions & JobDelivery;

export interface SearchOptions {
  /** 1 to 10 queries for batch search fan-out instead of a single `query`. */
  queries?: string[];
  /** Search index: `"web"` (default), `"auto"`, or any vertical index. */
  index?: SearchIndex;
  /** 1 to 20. Default 5. */
  maxResults?: number;
  domains?: string[];
  excludeDomains?: string[];
  maxAgeDays?: number;
  /** Keep only pages crawled on or after this UTC date (`YYYY-MM-DD`) or ISO 8601 timestamp with UTC offset. */
  startCrawlDate?: string;
  /** Keep only pages crawled on or before this UTC date (`YYYY-MM-DD`) or ISO 8601 timestamp with UTC offset. */
  endCrawlDate?: string;
  /** Point-in-time snapshot cutoff (`YYYY-MM-DD` or ISO 8601 with UTC offset). */
  asOf?: string;
  timeoutMs?: number;
  relevanceMode?: "balanced" | "strict";
  ranking?: "lexical" | "semantic";
  effort?: "turbo" | "fast" | "balanced" | "deep";
  /** Optional semantic similarity floor (0 < minScore <= 1) for relevance abstention. */
  minScore?: number;
  /** Supplement or fuse native index hits with Vitna's own Bing SERP engine (`off`, `auto`, or `always`). */
  webFallback?: WebFallbackMode;
  /** Require every returned result to contain all listed phrases (1 to 5, case-insensitive). */
  includeText?: string[];
  /** Exclude any result containing any listed phrase (1 to 5, case-insensitive). */
  excludeText?: string[];
  /** Inline stored page contents, excerpts, highlights, or bounded livecrawl hydration. */
  contents?: ContentsOptions;
  /** Also scrape each returned hit live in one request. */
  scrape?: boolean | SearchScrapeOptions;
}

export type MapOptions = PageControls & Discovery;

export interface CrawlOptions extends PageControls, Discovery {
  format?: "markdown" | "text" | "html";
  /** Per page. */
  maxCharacters?: number;
  /** Extract only the main content (true by default); false keeps header, nav, aside, and footer chrome. */
  onlyMainContent?: boolean;
  /** Keep only elements matching these CSS selectors (1 to 20). */
  includeTags?: string[];
  /** Omit elements matching these CSS selectors (1 to 20). */
  excludeTags?: string[];
  /** Extract data from each crawled page; adds `data` or `extractError` per page. */
  extract?: Extraction;
  /** Return ranked verbatim passages from each crawled page. */
  highlights?: HighlightsOption;
  /** Summarize each crawled page. */
  summary?: boolean | { query?: string; maxCharacters?: number };
  /** Answer one question per crawled page; adds `answer` or `answerError`. */
  question?: string;
  /** The whole crawl, 1,000 to 600,000 milliseconds. */
  jobTimeoutMs?: number;
  injection?: InjectionMode;
  redact?: Redaction;
  ocr?: OcrMode;
}

export interface ExtractOptions extends PageControls, Discovery, Extraction {
  url?: string;
  /** 1 to 20 pages, instead of `url`. */
  urls?: string[];
  /** The id of a saved or built-in recipe, instead of schema, selectors and prompt. */
  recipe?: string;
  /** Deterministically re-induce missing required recipe fields from JSON-LD and DOM structure without mutating the stored recipe. */
  autoHeal?: boolean;
  /** A model reads the pages with these taken out, and the data is redacted too. */
  redact?: Redaction;
}

export type StartExtractOptions = ExtractOptions & JobDelivery;

export interface ScreenshotOptions extends PageControls {
  format?: "png" | "jpeg";
  width?: number;
  height?: number;
  /** Default true. */
  fullPage?: boolean;
}

export interface PdfOptions extends PageControls {
  width?: number;
  height?: number;
  /** Printed page ranges from 1 to 1,000, such as "1-3" or "1-2,5". */
  pageRanges?: string;
  /** Page render scale factor from 0.1 to 2. */
  scale?: number;
  /** Include CSS background graphics. Default true. */
  printBackground?: boolean;
}

export type DocumentKind = "pdf" | "docx" | "xlsx" | "pptx";

export interface DocumentsOptions extends PageControls {
  /** Default ["pdf"]. */
  kinds?: DocumentKind[];
  /** How many of the links found to download, 1 to 20. Default 10. */
  maxFiles?: number;
  /** Default true; false lists the links without downloading any. */
  download?: boolean;
}

export type ProductOptions = PageControls;
export type CompanyOptions = PageControls;

export interface CatalogOptions {
  maxProducts?: number;
}
export type StartCatalogOptions = CatalogOptions & JobDelivery;

export interface CareersOptions {
  maxJobs?: number;
  /** Read each posting's description. Default true. */
  descriptions?: boolean;
}

export type IrKind = "presentation" | "press_release" | "financial_report" | "transcript" | "webcast" | "other";

export type DiffMode = "prose" | "pricing" | "policy" | "risk_factors";

export interface DiffOptions {
  /** Baseline public HTTPS URL (mutually exclusive with `beforeText`). */
  beforeUrl?: string;
  /** Baseline inline markdown or plain text snapshot (mutually exclusive with `beforeUrl`). */
  beforeText?: string;
  /** Updated public HTTPS URL (mutually exclusive with `afterText`). */
  afterUrl?: string;
  /** Updated inline markdown or plain text snapshot (mutually exclusive with `afterUrl`). */
  afterText?: string;
  /** Materiality scoring mode. Default "prose". */
  mode?: DiffMode;
  /** Maximum number of changes to return, 1 to 200. Default 50. */
  maxChanges?: number;
  render?: RenderMode;
  timeoutMs?: number;
  retries?: number;
}

export interface DiffResult {
  mode: DiffMode;
  unchanged: boolean;
  truncated: boolean;
  before: { source: "url" | "inline"; url: string | null; title: string | null; characters: number; contentHash: string };
  after: { source: "url" | "inline"; url: string | null; title: string | null; characters: number; contentHash: string };
  summary: { added: number; removed: number; modified: number; total: number; unchangedBlocks: number; maxMateriality: number; changedRatio: number };
  changes: Array<{ kind: "added" | "removed" | "modified"; section: string | null; beforeQuote: string | null; afterQuote: string | null; numericDeltas: Array<{ before: string | null; after: string | null }>; materialityScore: number }>;
  attestation: { algorithm: "sha256"; digest: string; comparedAt: string };
  pages: number;
  meta: Meta;
}

export type ParseFormat = "structured" | "markdown" | "both";

export interface ParseOptions {
  /** Public HTTPS URL to a PDF, DOCX, XLSX or PPTX file (mutually exclusive with `documentBase64`). */
  url?: string;
  /** Base64-encoded PDF, DOCX, XLSX or PPTX bytes up to 16 MiB (mutually exclusive with `url`). */
  documentBase64?: string;
  /** Optional filename hint when supplying `documentBase64`. */
  filename?: string;
  /** Optional document format override. */
  kind?: "pdf" | "docx" | "xlsx" | "pptx";
  /** Output sections to include. Default "both". */
  format?: ParseFormat;
  /** Maximum pages, sheets or slides to parse, 1 to 500. Default 100. */
  maxPages?: number;
  /** Maximum extracted characters, 100 to 1,000,000. Default 200,000. */
  maxCharacters?: number;
  /** Force browser rendering when downloading a URL behind a challenge. Default false. */
  render?: RenderMode;
  /** Self-hosted OCR fallback for scanned PDFs: "off", "auto" (default), or "force". */
  ocr?: OcrMode;
  timeoutMs?: number;
}
export type StartParseOptions = ParseOptions & JobDelivery;

export interface ParseResult {
  source: "url" | "base64";
  url: string | null;
  filename: string | null;
  kind: "pdf" | "docx" | "xlsx" | "pptx";
  title: string;
  bytes: number | null;
  contentHash: string | null;
  pages?: Array<{ index: number; label: string; charStart: number; charEnd: number; markdown?: string; blocks: Array<Loose>; bboxes?: Array<Loose>; tables?: Array<Loose> }>;
  tables?: Array<{ page: number; index: number; headers: string[]; rows: string[][]; rowCount: number; columnCount: number; charStart: number; charEnd: number; bbox?: number[] }>;
  markdown?: string;
  text: string;
  stats: { pages: number; parsedPages: number; blocks: number; tables: number; characters: number; truncated: boolean };
  pagesConsumed: number;
  ocr?: OcrMeta;
  meta: Meta;
}

export type EntityModule = "profile" | "careers" | "ir" | "infra" | "filings" | "news";

export type GridStrategy = "entity" | "search" | "verify" | "source";

export interface GridEntity {
  name: string;
  domain?: string;
  ticker?: string;
}

export interface GridColumn {
  id: string;
  label?: string;
  strategy: GridStrategy;
  field?: string;
  query?: string;
  claim?: string;
  provider?: string;
  capability?: string;
  options?: Loose;
}

export interface GridDiscoverOptions {
  query: string;
  entityType?: "company" | "person" | "paper" | "product" | "organization" | "any";
  count?: number;
  maxEntities?: number;
  criteria?: Array<string | { id?: string; description: string; required?: boolean }>;
  domains?: string[];
  excludeDomains?: string[];
  queries?: string[];
  index?: string;
  asOf?: string;
}

export interface GridBudgetOptions {
  maxSearches?: number;
  maxVerifications?: number;
  maxDurationMs?: number;
}

export interface GridSaveDatasetOptions {
  name?: string;
  intervalSeconds?: number;
  retainRuns?: number;
}

export interface GridDatasetReceipt {
  id: string;
  name: string;
  run: number;
  status: string;
  records: number;
  added: number;
  changed: number;
  removed: number;
  truncated: boolean;
  created?: boolean;
}

export interface GridOptions {
  entities?: GridEntity[];
  discover?: GridDiscoverOptions;
  budget?: GridBudgetOptions;
  maxEntities?: number;
  saveDataset?: boolean | GridSaveDatasetOptions;
  datasetId?: string;
  columns?: GridColumn[];
  concurrency?: number;
  timeoutMs?: number;
}
export type StartGridOptions = GridOptions & JobDelivery;

export interface GridResult {
  columns: Array<{ id: string; label: string; strategy: GridStrategy }>;
  rows: Array<{ entity: { name: string; domain: string | null; ticker: string | null; url?: string }; verification?: Array<{ id: string; criterion: string; required: boolean; verdict: string; quote: string | null; url: string | null; attestationDigest: string }>; cells: Record<string, { status: "ok" | "error"; value: unknown; url: string | null; quote?: string | null; title?: string | null; dataAsOf?: string | null; attestationDigest?: string | null; errorCode?: string; retrievedAt: string }> }>;
  discovery?: { query: string; entityType: string; requestedCount: number; candidatesEvaluated: number; matchedCount: number; rejectedCount: number; stopReason: string; usage: { searches: number; verifications: number; durationMs: number }; budget: { maxSearches: number; maxVerifications: number; maxDurationMs: number } };
  dataset?: GridDatasetReceipt;
  summary: { entities: number; columns: number; cells: number; completed: number; failed: number };
  completedAt: string;
  meta: Meta;
}

export interface EntityOptions {
  /** Optional company name hint for filings and news modules. */
  name?: string;
  /** Optional stock ticker symbol (e.g. "NVDA") for SEC EDGAR filings. */
  ticker?: string;
  /** Modules to aggregate in parallel. Default ["profile", "careers", "ir", "infra"]. */
  modules?: EntityModule[];
  /** Maximum items returned per module, 1 to 50. Default 10. */
  maxItems?: number;
  timeoutMs?: number;
}

export interface EntityResult {
  domain: string;
  url: string;
  name: string | null;
  ticker: string | null;
  modules: EntityModule[];
  profile?: Loose;
  careers?: { platform: string | null; boardUrl: string | null; total: number; topDepartments: Array<{ name: string; count: number }>; sampleJobs: Array<Loose> };
  ir?: { irUrl: string; platform: "q4" | "html"; total: number; items: Array<Loose> };
  infra?: { dnsProvider: string | null; mailProviders: string[]; saasSignals: string[]; spf: { present: boolean; includes: string[] }; dmarc: string | null; ns: string[]; mx: string[] };
  filings?: Loose;
  news?: { total: number; items: Array<Loose> };
  errors: Array<{ module: EntityModule; code: string }>;
  retrievedAt: string;
  meta: Meta;
}

export interface IrOptions {
  /** Filter returned IR items to these kinds. */
  kinds?: IrKind[];
  /** Maximum number of items to return, 1 to 200. Default 50. */
  maxItems?: number;
  /** Follow up to two high-signal IR section pages when reading HTML portals. Default true. */
  followSections?: boolean;
  render?: RenderMode;
  timeoutMs?: number;
  retries?: number;
}

export interface IrResult {
  url: string;
  irUrl: string;
  platform: "q4" | "html";
  feeds: string[];
  items: Array<{ title: string; kind: IrKind; url: string; fileType: string | null; fileSize: string | null; publishedAt: string | null; fiscalPeriod: string | null; eventTitle: string | null; source: string }>;
  total: number;
  truncated: boolean;
  pages: number;
  meta: Meta;
}

export interface ResearchOptions {
  maxSources?: number;
  /** Read these pages instead of searching. */
  urls?: string[];
  /** Follow query-relevant links discovered on read pages across bounded rounds. */
  followLinks?: boolean;
  /** Write an answer from the sources. Default true. */
  answer?: boolean;
  /** Synthesis engine preference: "auto" (BYOK/operator/native), "native" (zero-LLM), or "llm" (fail closed without LLM). */
  synthesis?: "auto" | "native" | "llm";
  render?: RenderMode;
  timeoutMs?: number;
  maxRounds?: number;
  maxQueries?: number;
  maxPages?: number;
  planQueries?: boolean;
  /** The shape of a structured answer. */
  schema?: JsonSchema;
}
export type StartResearchOptions = ResearchOptions & JobDelivery;

export interface VerifyOptions {
  /** 1 to 10 public HTTPS URLs to check instead of searching. */
  urls?: string[];
  /** Custom discovery query when `urls` is omitted. */
  query?: string;
  /** Maximum number of source pages to check, 1 to 10. Default 3. */
  maxSources?: number;
  /** Minimum content-word overlap required for grounding support, 0 to 1. Default 0.45. */
  minOverlap?: number;
  render?: RenderMode;
  timeoutMs?: number;
  retries?: number;
}

export interface VerifyResult {
  claim: string;
  verdict: "supported" | "partial" | "unsupported";
  coverage: { status: "matched" | "partial" | "insufficient"; claims: number; supportedClaims: number; unsupported: number };
  segments: Array<{ index: number; text: string; supported: boolean; overlap: number | null; reasons: string[]; details: Array<{ reason: string; text: string }>; citationIds: string[] }>;
  evidence: Array<{ id: string; url: string; title: string; retrievedAt: string; contentHash: string; quote: string; charStart: number; charEnd: number; overlap: number; supports: boolean; matchedSegments: number[] }>;
  sources: Array<{ id: number; url: string; title: string; retrievedAt: string; contentHash: string }>;
  errors: Array<{ url: string; code: string }>;
  attestation: { engine: string; checkedAt: string; minOverlap: number; digest: string };
  meta: Meta;
}

export interface MonitorOptions extends PageControls {
  /** `"page"` watches one URL; `"web"` watches search results for `query`. */
  kind?: "page" | "web";
  /** Required for a page monitor. */
  url?: string;
  /** Required for a web monitor. */
  query?: string;
  /** 1 to 20. Default 10 (web monitors). */
  maxResults?: number;
  domains?: string[];
  excludeDomains?: string[];
  ranking?: "lexical" | "semantic";
  /** Alert condition for new hits on a web monitor. */
  goal?: string;
  /** Story-level deduplication (`"story"` default) or strict URL uniqueness (`"url"`). */
  dedup?: "story" | "url";
  maxAgeDays?: number;
  minSnippetCharacters?: number;
  summarize?: boolean;
  schema?: JsonSchema;
  /** Suppress noisy diffs on a page monitor. */
  meaningfulChange?: MeaningfulChangeOption;
  /** Compute typed structural diffs and SHA-256 attestations on a page monitor. */
  diffMode?: DiffMode;
  /** Minimum structural materiality score (0 to 1) required to fire a change event; requires `diffMode`. */
  minMateriality?: number;
  /** 60 to 2,592,000. Default 3,600. */
  intervalSeconds?: number;
  webhookUrl?: string;
  selectors?: Selectors;
  recipe?: string;
}

// ---- Results ----

export interface PageDocument {
  url: string;
  title: string;
  format: "markdown" | "text" | "html";
  content: string;
  links: string[];
  metadata: {
    description: string | null;
    language: string | null;
    /** When the URL served a PDF, Word, Excel or PowerPoint file. */
    document?: { kind: string; contentType: string; filename?: string; bytes: number; pages?: number; sheets?: number; slides?: number; truncated?: boolean };
  };
  truncated: boolean;
  /** With `highlights`. */
  highlights?: Highlight[];
  offsetUnit?: "unicode_code_points";
  /** With `extract` on a crawl or scrape. */
  data?: Record<string, unknown>;
  extraction?: ExtractionReport;
  extractionEngine?: EngineInfo;
  /** When per-page extraction fails during a crawl. */
  extractError?: string;
  /** With `question`. */
  answer?: string;
  answerEngine?: EngineInfo;
  /** When per-page question answering fails during a crawl. */
  answerError?: string;
  /** With `redact`: what came out, by kind. */
  redacted?: RedactionCounts;
  /** With `injection`. */
  injection?: InjectionReport;
}

export type RedactionCounts = Partial<Record<PiiKind, number>>;

export interface InjectionFinding {
  kind: string;
  severity: "low" | "medium" | "high";
  /** `content`, `characters`, `hidden_text`, `comment`, `attribute` or `meta`. */
  where: string;
  /** Whether the text reaches the returned content. */
  inContent: boolean;
  excerpt: string;
}

export interface InjectionReport {
  risk: "none" | "low" | "medium" | "high";
  findings: InjectionFinding[];
  /** With `strip`: invisible characters removed from `content`. */
  stripped?: number;
}

/** What screenshot and scrape steps captured, each with its step's index. */
export interface ActionCaptures {
  screenshots: Array<{ index: number; contentType: "image/png" | "image/jpeg"; base64: string; bytes: number }>;
  scrapes: Array<{ index: number; url: string; title: string; format: PageDocument["format"]; content: string; links: string[]; truncated: boolean; injection?: InjectionReport }>;
}

export interface ExtractionReport { parts: number; truncated: boolean; repaired: number }
export interface EngineInfo { engine: string; mode?: string; model?: string; [key: string]: unknown }

export interface ScrapeResult extends PageDocument {
  /** With screenshot or scrape steps in `actions`. */
  actions?: ActionCaptures;
  meta: Meta;
}

export interface BatchScrapeResult {
  urls: string[];
  pages: Array<PageDocument & { actions?: ActionCaptures }>;
  errors: PageError[];
  counts: { total: number; completed: number; failed: number };
  truncated: boolean;
  meta: Meta;
}

export type SearchScrapedPage =
  | ({ status: "ok" } & PageDocument & { actions?: ActionCaptures })
  | { status: "failed"; error: string };

export interface SearchResult {
  query: string;
  ranking: "lexical" | "semantic";
  results: Array<{ url: string; title: string; snippet: string; scrape?: SearchScrapedPage }>;
  engine: EngineInfo | null;
  meta: Meta;
}

export interface MapResult { url: string; urls: string[]; truncated: boolean; meta: Meta }

export interface PageError { url: string; code: string }

export interface ExtractResult {
  url: string;
  urls: string[];
  data: Record<string, unknown>;
  /** One per page, for a recipe's run. */
  rows?: Array<{ url: string; data?: Record<string, unknown>; error?: string }>;
  errors: PageError[];
  extraction?: ExtractionReport;
  extractionEngine?: EngineInfo;
  /** With `redact`: what came out of `data` and `rows`, by kind. */
  redacted?: RedactionCounts;
  meta: Meta;
}

export interface Artifact { contentType: string; base64: string; bytes: number }
export interface CaptureResult { url: string; title: string; artifact: Artifact; meta: Meta }

/** A document link on the page, and the words it is linked by. */
export interface DocumentLink { url: string; text?: string }
export interface DownloadedDocument {
  url: string;
  /** Where a redirect served it from, when that differs from url. */
  finalUrl?: string;
  text?: string;
  kind: DocumentKind;
  contentType: string;
  filename?: string;
  bytes: number;
  sha256: string;
  base64: string;
}
export interface DocumentsResult {
  url: string;
  found: DocumentLink[];
  documents: DownloadedDocument[];
  errors: PageError[];
  /** Links in found that were not downloaded or listed past the limit. */
  truncated: boolean;
  meta: Meta;
}

export type JobStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

/** A batch scrape, extraction, research, catalog or backfill job. */
export interface TaskJob<Result = Record<string, unknown>> {
  id: string;
  kind: "batch" | "extract" | "research" | "catalog" | "backfill" | string;
  status: JobStatus;
  createdAt: string;
  updatedAt: string;
  /** Deadline by which a queued job must start before the 48-hour burst queue expires it. */
  queuedUntil?: string;
  startedAt: string | null;
  finishedAt: string | null;
  jobTimeoutMs: number;
  progress: Record<string, unknown>;
  /** Present once the job has completed. */
  result: Result | null;
  resultBytes: number;
  resultAvailable: boolean;
  error: { code: string; message?: string } | null;
  recovery?: Record<string, unknown>;
  webhook: Record<string, unknown>;
  meta?: Meta;
}

export interface CrawlJob {
  id: string;
  kind: "crawl";
  status: JobStatus;
  url: string;
  createdAt: string;
  updatedAt: string;
  maxPages: number;
  maxDepth: number;
  maxBreadth: number;
  jobTimeoutMs: number;
  format: "markdown" | "text" | "html";
  /** With `includeContent: false`, each page comes without its content. */
  pages: Array<PageDocument | Omit<PageDocument, "content">>;
  errors: PageError[];
  counts: { attempted: number; completed: number; failed: number; discovered: number };
  truncated: boolean;
  truncationReason?: string;
  recovery?: Record<string, unknown>;
  /** When the job was read with offset or limit. */
  pagination?: { offset: number; limit: number; total: number; nextOffset: number | null };
  meta?: Meta;
}

export type Job = TaskJob | CrawlJob;

export interface ResearchEvent { event: string; data: unknown }

export interface WaitOptions {
  /** At least 250. Default 5,000: each poll counts against the per-minute limit. */
  pollIntervalMs?: number;
  /** Default 900,000. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface BrowserConnectionOptions {
  /** Two uppercase letters, e.g. `"DE"`. Automatically synchronizes locale and timezone unless overridden. */
  country?: string;
  network?: "auto" | "datacenter" | "isp" | "residential";
  /** 1 to 64 letters, numbers, underscores, or hyphens. Keeps proxy route sticky and names a persistent session. */
  session?: string;
  /** Durable encrypted named browser profile identifier (1 to 64 letters, numbers, underscores, or hyphens). */
  profileId?: string;
  /** Durable profile TTL in seconds, 1 to 604,800 (7 days). Requires `profileId`. */
  profileTtlSeconds?: number;
  /** Zero-markup bring-your-own HTTP/HTTPS proxy URL (sent via header, never logged). */
  byoProxy?: string;
  /** Opt-in authenticated POST requests restricted to `allowedOrigins`. */
  allowAuthPost?: boolean;
  /** Public HTTPS origins allowed when `allowAuthPost: true`. */
  allowedOrigins?: string[];
  /** Hydrate and persist encrypted cookies under `session` across CDP sessions. Requires `session` or `profileId`. */
  persist?: boolean;
  /** Explicit BCP 47 language tag, e.g. `"de-DE"`. */
  language?: string;
  /** Explicit IANA timezone, e.g. `"Europe/Berlin"`. */
  timezone?: string;
}

export interface BrowserConnection {
  /** Authenticated WebSocket endpoint (`wss://.../v1/browser?...`) for Playwright `connectOverCDP`, Puppeteer `connect`, or Stagehand. */
  url: string;
  headers: { authorization: string; "x-vitna-byo-proxy"?: string };
}

export interface ConnectBrowserOptions extends BrowserConnectionOptions {
  /** Automation driver to connect with. Default `"playwright"`. */
  driver?: "playwright" | "puppeteer" | "stagehand";
  /** Optional pre-imported Playwright module (or `chromium` BrowserType). */
  playwright?: unknown;
  /** Optional pre-imported Puppeteer module. */
  puppeteer?: unknown;
  /** Optional pre-imported Stagehand module or constructor. */
  stagehand?: unknown;
  /** Extra options forwarded to `connectOverCDP`, `connect`, or Stagehand constructor. */
  cdpOptions?: Record<string, unknown>;
}

export interface BrowserProfile {
  id: string;
  exists: boolean;
  active: boolean;
  expiresAt: string;
  ttlRemainingMs: number;
  cookieCount: number;
  originCount: number;
  bytes: number;
  durable: boolean;
  encrypted: boolean;
}

type Loose = Record<string, unknown>;

export declare class Vitna {
  constructor(options?: ClientOptions);

  scrape(url: string, options?: ScrapeOptions, request?: RequestOptions): Promise<ScrapeResult>;
  /** The same route as scrape. */
  read(url: string, options?: ScrapeOptions, request?: RequestOptions): Promise<ScrapeResult>;
  /** Scrape up to 20 URLs in one request. */
  batchScrape(urls: string[], options?: BatchScrapeOptions, request?: RequestOptions): Promise<BatchScrapeResult>;
  /** Scrape up to 100 URLs as a background job; wait on it with waitForJob. */
  startBatchScrape(urls: string[], options?: StartBatchScrapeOptions, request?: RequestOptions): Promise<TaskJob<BatchScrapeResult>>;
  search(query: string, options?: SearchOptions, request?: RequestOptions): Promise<SearchResult>;
  map(url: string, options?: MapOptions, request?: RequestOptions): Promise<MapResult>;
  screenshot(url: string, options?: ScreenshotOptions, request?: RequestOptions): Promise<CaptureResult>;
  pdf(url: string, options?: PdfOptions, request?: RequestOptions): Promise<CaptureResult>;
  /** The PDFs (or other documents) a page links to, downloaded. */
  documents(url: string, options?: DocumentsOptions, request?: RequestOptions): Promise<DocumentsResult>;
  product(url: string, options?: ProductOptions, request?: RequestOptions): Promise<{ url: string; data: Loose; meta: Meta }>;
  company(url: string, options?: CompanyOptions, request?: RequestOptions): Promise<{ url: string; data: Loose; meta: Meta }>;
  careers(url: string, options?: CareersOptions, request?: RequestOptions): Promise<Loose & { meta: Meta }>;
  /** Verify a claim deterministically against supplied URLs or discovered pages, returning verbatim citations and a SHA-256 attestation digest. */
  verify(claim: string, options?: VerifyOptions, request?: RequestOptions): Promise<VerifyResult>;
  /** Discover and extract Investor Relations releases, presentations, financial reports, transcripts and webcasts. */
  ir(url: string, options?: IrOptions, request?: RequestOptions): Promise<IrResult>;
  /** Compute a deterministic structural diff across two URLs or inline text snapshots with materiality scoring and SHA-256 attestation. */
  diff(options: DiffOptions, request?: RequestOptions): Promise<DiffResult>;
  /** Parse a PDF, DOCX, XLSX or PPTX document into structured pages, blocks, tables, markdown and character offsets. */
  parse(options: ParseOptions, request?: RequestOptions): Promise<ParseResult>;
  /** Parse a large scanned or structured document (up to 200 OCR pages) as a background job. */
  startParse(options: StartParseOptions, request?: RequestOptions): Promise<TaskJob<ParseResult>>;
  /** Build a live company digital footprint and alt-data dossier across profile, careers, IR, DNS/SaaS infra, SEC filings and news. */
  entity(domain: string, options?: EntityOptions, request?: RequestOptions): Promise<EntityResult>;
  /** Enrich an entities-by-columns table synchronously with cited cells. */
  grid(options: GridOptions, request?: RequestOptions): Promise<GridResult>;
  /** Enrich an entities-by-columns table as a background job. */
  startGrid(options: StartGridOptions, request?: RequestOptions): Promise<TaskJob<GridResult>>;

  extract(options: ExtractOptions, request?: RequestOptions): Promise<ExtractResult>;
  startExtract(options: StartExtractOptions, request?: RequestOptions): Promise<TaskJob<ExtractResult>>;
  research(query: string, options?: ResearchOptions, request?: RequestOptions): Promise<Loose & { meta: Meta }>;
  startResearch(query: string, options?: StartResearchOptions, request?: RequestOptions): Promise<TaskJob>;
  researchStream(query: string, options?: ResearchOptions, request?: RequestOptions): AsyncGenerator<ResearchEvent, void, undefined>;
  catalog(url: string, options?: CatalogOptions, request?: RequestOptions): Promise<Loose & { meta: Meta }>;
  startCatalog(url: string, options?: StartCatalogOptions, request?: RequestOptions): Promise<TaskJob>;

  startCrawl(url: string, options?: CrawlOptions, request?: RequestOptions): Promise<CrawlJob>;
  /** Starts a crawl and waits for it, returning the finished job with its pages. */
  crawl(url: string, options?: CrawlOptions, wait?: WaitOptions): Promise<CrawlJob>;
  job(id: string, options?: { offset?: number; limit?: number; includeContent?: boolean } & RequestOptions): Promise<Job>;
  cancelJob(id: string, request?: RequestOptions): Promise<Job>;
  waitForJob(id: string, options?: WaitOptions): Promise<Job>;
  crawlPages(id: string, options?: { includeContent?: boolean; signal?: AbortSignal }): AsyncGenerator<CrawlJob["pages"][number], void, undefined>;

  /** Build the authenticated WebSocket URL and headers for Playwright, Puppeteer, or Stagehand against `/v1/browser`. */
  browserConnection(options?: BrowserConnectionOptions): BrowserConnection;
  /** Returns the authenticated WebSocket URL (`wss://.../v1/browser?...`). */
  browserWsUrl(options?: BrowserConnectionOptions): string;
  /** One-line CDP browser connection helper for Playwright, Puppeteer, or Stagehand. */
  connectBrowser<T = unknown>(options?: ConnectBrowserOptions): Promise<T>;
  clearSession(session: string, request?: RequestOptions): Promise<Loose>;
  status(request?: RequestOptions): Promise<Loose & { capabilities: Loose; limits: Loose }>;
  usage(request?: RequestOptions): Promise<Loose & { usage: Loose; limits: Loose }>;

  readonly monitors: {
    create(options: MonitorOptions, request?: RequestOptions): Promise<Loose & { id: string }>;
    list(request?: RequestOptions): Promise<{ monitors: Array<Loose & { id: string }> }>;
    get(id: string, request?: RequestOptions): Promise<Loose & { id: string }>;
    delete(id: string, request?: RequestOptions): Promise<Loose>;
    check(id: string, request?: RequestOptions): Promise<Loose & { id: string }>;
  };
  readonly recipes: {
    draft(options: Loose, request?: RequestOptions): Promise<Loose>;
    create(options: Loose, request?: RequestOptions): Promise<Loose & { id: string }>;
    list(options?: ({ scope?: "user" | "builtin" | "all" } & RequestOptions)): Promise<{ recipes: Array<Loose & { id: string }> }>;
    get(id: string, request?: RequestOptions): Promise<Loose & { id: string }>;
    delete(id: string, request?: RequestOptions): Promise<Loose>;
  };
  readonly browserProfiles: {
    get(id: string, request?: RequestOptions): Promise<BrowserProfile & { meta: Meta }>;
    delete(id: string, request?: RequestOptions): Promise<{ id: string; deleted: boolean; meta: Meta }>;
  };
  readonly datasets: {
    create(definition: Loose, request?: RequestOptions): Promise<Loose & { id: string }>;
    list(request?: RequestOptions): Promise<Loose>;
    get(id: string, request?: RequestOptions): Promise<Loose & { id: string }>;
    delete(id: string, request?: RequestOptions): Promise<Loose>;
    run(id: string, request?: RequestOptions): Promise<Loose>;
    /** The records file's text, JSON Lines unless `format` is `csv`. */
    records(id: string, options?: { run?: number | "latest"; format?: "jsonl" | "csv" } & RequestOptions): Promise<string>;
    changes(id: string, options?: { after?: number } & RequestOptions): Promise<Loose>;
  };
  readonly published: {
    list(request?: RequestOptions): Promise<Loose>;
    get(slug: string, request?: RequestOptions): Promise<Loose>;
    records(slug: string, options?: { run?: number | "latest"; format?: "jsonl" | "csv" } & RequestOptions): Promise<string>;
    changes(slug: string, options?: { after?: number } & RequestOptions): Promise<Loose>;
  };
  readonly sources: {
    list(request?: RequestOptions): Promise<Loose>;
    get(provider: string, request?: RequestOptions): Promise<Loose>;
    find(options: Loose, request?: RequestOptions): Promise<Loose>;
    run(options: Loose, request?: RequestOptions): Promise<Loose>;
  };
  readonly firehose: {
    read(options?: { after?: number; limit?: number; domain?: string | string[]; language?: string | string[]; text?: boolean } & RequestOptions): Promise<Loose & { next: number }>;
    events(options?: { topic?: string | string[]; since?: string; limit?: number } & RequestOptions): Promise<Loose & { events: Loose[]; count: number }>;
    backfill(options: Loose, request?: RequestOptions): Promise<TaskJob>;
  };

  /** Any route under /v1/, for one this client does not name yet. */
  request<T = unknown>(method: "GET" | "POST" | "DELETE", path: string, options?: { body?: unknown; query?: Record<string, string | number | boolean | string[] | undefined> } & RequestOptions): Promise<T>;
}

/** Build the authenticated WebSocket URL for Vitna's Browser CDP API (/v1/browser). */
export declare function browserWsUrl(options?: BrowserConnectionOptions & Pick<ClientOptions, "apiKey" | "baseUrl"> & { client?: Vitna }): string;
/** One-line Playwright, Puppeteer, or Stagehand connection helper for Vitna's Browser CDP API. */
export declare function connectBrowser<T = unknown>(options?: ConnectBrowserOptions & Pick<ClientOptions, "apiKey" | "baseUrl"> & { client?: Vitna }): Promise<T>;

export declare class VitnaAccount {
  constructor(options: { ownerToken: string; baseUrl?: string; fetch?: typeof fetch; maxRetries?: number; timeoutMs?: number });
  static activate(options: { activationToken: string; label?: string; baseUrl?: string; fetch?: typeof fetch; signal?: AbortSignal }): Promise<Loose>;
  account(request?: RequestOptions): Promise<Loose>;
  rotateOwnerToken(request?: RequestOptions): Promise<Loose>;
  /** A month's usage statement, `YYYY-MM`. */
  invoice(month: string, request?: RequestOptions): Promise<Loose>;
  readonly keys: {
    list(request?: RequestOptions): Promise<Loose & { keys: Loose[] }>;
    create(options?: { label?: string; expiresAt?: string }, request?: RequestOptions): Promise<Loose>;
    revoke(id: string, request?: RequestOptions): Promise<Loose>;
    rotate(id: string, options?: { label?: string; expiresAt?: string }, request?: RequestOptions): Promise<Loose>;
  };
}

// ---- Vitna Search ----

export interface SearchClientOptions {
  /** A Search key, `vitna_search_...`, or the org's platform key, `vitna_key_...`. Defaults to VITNA_SEARCH_KEY, then VITNA_KEY. */
  apiKey?: string;
  /** Defaults to https://search.vitna.ai. */
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Retries of a 429, and of a GET or DELETE after a network failure or a 502, 503 or 504. Default 2. */
  maxRetries?: number;
  /** Per request, in milliseconds. Default 60,000. */
  timeoutMs?: number;
}

export type LivecrawlMode = "never" | "fallback" | "preferred" | "always";
export type SynthesisMode = "auto" | "llm" | "extractive";

export interface ContentsExtrasOptions {
  /** Return up to 20 resolved outgoing public HTTPS links per page. */
  links?: number;
  /** Return up to 10 resolved public HTTPS image URLs per page (livecrawl). */
  imageLinks?: number;
}

export interface ContentsSubpage {
  url: string;
  title?: string;
  status: "ok" | "page_not_indexed" | "extraction_unavailable" | "livecrawl_blocked" | "livecrawl_unavailable" | "livecrawl_timeout";
  contentChangedAt?: string;
  snapshotAsOf?: string;
  totalCharacters?: number;
  text?: string;
  characters?: number;
  truncated?: boolean;
  budgetTruncated?: boolean;
  highlights?: Highlight[];
  excerpts?: Highlight[];
  excerptsOrder?: "keyword" | "meaning";
  summary?: string;
  summaryEngine?: string;
  summaryModel?: string;
  livecrawl?: { mode?: string; used?: boolean; cacheHit?: boolean; fallback?: string };
  offsetUnit?: "unicode_code_points";
}

/** Inline page contents, read from the index's stored text or bounded inline livecrawl. */
export interface ContentsOptions {
  /** True for up to 20,000 characters, or up to 100,000 (or `maxTokens`). */
  text?: boolean | { maxCharacters?: number; maxTokens?: number };
  /** True for a 1,000-character budget, or up to 4,000; `query` chooses the passages instead of the search's. */
  highlights?: boolean | { maxCharacters?: number; maxTokens?: number; query?: string };
  /** Windowed BM25/semantic excerpts for single-call agent grounding. */
  excerpts?: boolean | { maxCharacters?: number; maxTokens?: number; query?: string };
  /** Concise page summary (extractive fallback or LLM-synthesized when configured / BYOK). */
  summary?: boolean | { maxCharacters?: number; maxTokens?: number; query?: string };
  /** Extract resolved outgoing links (`0..20`) and image URLs (`0..10`). */
  extras?: ContentsExtrasOptions;
  /** Discover and hydrate up to 5 same-origin subpages per result (globally capped at 15 per response). */
  subpages?: number;
  /** Keyword or 1 to 5 keywords prioritizing which same-origin subpages to hydrate (requires `subpages >= 1`). */
  subpageTarget?: string | string[];
  /** Bounded inline livecrawl mode (refused when `asOf` / `snapshotAsOf` is set). */
  livecrawl?: LivecrawlMode;
  /** Per-page inline livecrawl timeout in ms (500 to 15,000). */
  livecrawlTimeoutMs?: number;
  maxTotalCharacters?: number;
  maxTotalTokens?: number;
  injection?: InjectionMode;
  snapshotAsOf?: string;
}

export type SingleSearchIndex =
  | "web" | "research" | "developer" | "government" | "filings" | "security"
  | "clinical" | "patents" | "knowledge" | "finance" | "public-records" | "health"
  | "ai" | "media" | "gaming" | "sports" | "listings" | "ecommerce" | "social"
  | "real-estate" | "jobs" | "legal" | "travel" | "energy-climate";

export type SearchIndex = "auto" | SingleSearchIndex;

export type WebFallbackMode = "off" | "auto" | "always";

export interface BatchContentsOptions extends ContentsOptions {
  /** Optional index to hydrate from (`"web"` default or any single vertical index). */
  index?: SingleSearchIndex;
  /** Optional query guiding highlights, excerpts, and summary selection. */
  query?: string;
  /** Point-in-time snapshot cutoff (`YYYY-MM-DD` or ISO 8601 with UTC offset). */
  asOf?: string;
}

export interface BatchContentsResult {
  results: Array<{
    url: string;
    title?: string;
    source?: Loose;
    contents: ResultContents;
  }>;
  statuses: Array<{ url: string; status: string }>;
  meta: Loose & {
    requestId: string;
    count: number;
    succeeded: number;
    failed: number;
    latencyMs: number;
    contextBudget?: Loose;
  };
}

export interface IndexSearchOptions {
  /** 1 to 10 queries for batch search fan-out instead of a single `query`. */
  queries?: string[];
  index?: SearchIndex;
  /** Exa-compatible category shorthand (e.g. "research paper", "company", "news", "github", "financial report"). */
  category?: string;
  mode?: "index";
  provider?: "auto" | "vitna" | "brave" | "exa" | "tavily";
  fallback?: boolean;
  /** 1 to 10, or up to 100 with mode "index". Default 5. */
  maxResults?: number;
  retrieval?: "keyword" | "semantic" | "hybrid";
  /** Optional cosine similarity floor (0 < minScore <= 1) for semantic/hybrid abstention. */
  minScore?: number;
  /** Supplement or fuse native index hits with Vitna's own Bing SERP engine (`off`, `auto`, or `always`). */
  webFallback?: WebFallbackMode;
  /** Require every returned result to contain all listed phrases (1 to 5, case-insensitive). */
  includeText?: string[];
  /** Exclude any result containing any listed phrase (1 to 5, case-insensitive). */
  excludeText?: string[];
  effort?: "turbo" | "fast" | "balanced" | "deep";
  rerank?: boolean;
  relevanceMode?: "balanced" | "strict";
  /** Up to three alternative phrasings, fused with the query by rank. */
  additionalQueries?: string[];
  domains?: string[];
  excludeDomains?: string[];
  /** Observed crawl age, 1 to 3,650 days. */
  maxAgeDays?: number;
  /** Keep only pages crawled on or after this UTC date (`YYYY-MM-DD`) or ISO 8601 timestamp with UTC offset. */
  startCrawlDate?: string;
  /** Keep only pages crawled on or before this UTC date (`YYYY-MM-DD`) or ISO 8601 timestamp with UTC offset. */
  endCrawlDate?: string;
  /** Point-in-time snapshot cutoff (`YYYY-MM-DD` or ISO 8601 with UTC offset). */
  asOf?: string;
  startPublishedDate?: string;
  endPublishedDate?: string;
  contents?: ContentsOptions;
  expand?: boolean;
  discover?: boolean;
  /** Pages to consider for the crawl; requires `expand: true`. */
  urls?: string[];
}

export interface SimilarOptions {
  index?: SingleSearchIndex;
  /** Exa-compatible category shorthand mapped to a native index. */
  category?: string;
  /** 1 to 100. Default 5. */
  maxResults?: number;
  /** Optional cosine similarity floor (0 < minScore <= 1) to suppress weak neighbors. */
  minScore?: number;
  domains?: string[];
  excludeDomains?: string[];
  maxAgeDays?: number;
  startCrawlDate?: string;
  endCrawlDate?: string;
  startPublishedDate?: string;
  endPublishedDate?: string;
  /** On /v1/similar, contents.highlights requires an explicit query. */
  contents?: ContentsOptions;
}

export interface SimilarResult {
  url: string;
  results: IndexedResult[];
  meta: Loose & { requestId: string; count: number; latencyMs: number };
}

export interface Highlight { text: string; start: number; end: number; fragment?: true }

export interface ResultContents {
  status: "ok" | "page_not_indexed" | "extraction_unavailable" | "livecrawl_blocked" | "livecrawl_unavailable" | "livecrawl_timeout";
  /** The stored text version the text and offsets come from. */
  contentChangedAt?: string;
  totalCharacters?: number;
  text?: string;
  characters?: number;
  truncated?: boolean;
  budgetTruncated?: boolean;
  highlights?: Highlight[];
  excerpts?: Highlight[];
  excerptsOrder?: "keyword" | "meaning";
  summary?: string;
  summaryEngine?: string;
  summaryModel?: string;
  extras?: { links?: string[]; imageLinks?: string[] };
  subpages?: ContentsSubpage[];
  livecrawl?: { mode?: string; used?: boolean; cacheHit?: boolean; cached?: boolean; status?: string; fallback?: string };
  injection?: InjectionReport;
  offsetUnit?: "unicode_code_points";
}

export interface IndexedResult {
  rank: number;
  title: string;
  url: string;
  snippet: string | null;
  /** Null: an observed crawl time is never presented as a publication date. */
  publishedAt: string | null;
  crawledAt?: string | null;
  contentChangedAt?: string;
  source?: { id: string; name: string; reusePolicy?: { name: string; url: string } };
  provenance?: Array<{ kind: string; provider: string; rank: number }>;
  contents?: ResultContents;
  [field: string]: unknown;
}

export interface IndexSearchResult {
  query: string;
  results: IndexedResult[];
  meta: Loose & { requestId: string; count: number; latencyMs: number };
}

export interface SearchResearchOptions {
  /** 1 to 5. Default 3. */
  maxSources?: number;
  /** 1 to 16,000 quoted characters. Default 8,000. */
  maxCharacters?: number;
  domains?: string[];
  excludeDomains?: string[];
  maxAgeDays?: number;
  expand?: boolean;
  discover?: boolean;
  /** Optional grounded answer synthesis attached to the verbatim brief. */
  synthesize?: boolean | SynthesisMode;
  /** Optional JSON Schema (type: "object") strictly validated against synthesized `data` (requires LLM synthesis). */
  outputSchema?: JsonSchema;
}

export interface GroundingSummary {
  status: CoverageStatus;
  claims: number;
  supportedClaims: number;
  segments: number;
  supported: number;
  unsupported: number;
  abstained: boolean;
  minOverlap: number;
  unsupportedSegments?: Array<{ index: number; text: string; reasons: GroundingReason[]; citationIds: string[] }>;
}

export interface SynthesizeAnswerOptions {
  index?: SearchIndex;
  category?: string;
  /** 1 to 10. Default 5. */
  maxSources?: number;
  /** 400 to 24,000. Default 8,000. */
  maxCharacters?: number;
  effort?: "fast" | "balanced" | "deep";
  retrieval?: "keyword" | "semantic" | "hybrid";
  /** Optional cosine similarity floor (0 < minScore <= 1) for semantic/hybrid abstention. */
  minScore?: number;
  /** Supplement or fuse native index hits with Vitna's own Bing SERP engine (`off`, `auto`, or `always`). */
  webFallback?: WebFallbackMode;
  domains?: string[];
  excludeDomains?: string[];
  maxAgeDays?: number;
  startCrawlDate?: string;
  endCrawlDate?: string;
  startPublishedDate?: string;
  endPublishedDate?: string;
  asOf?: string;
  livecrawl?: LivecrawlMode;
  livecrawlTimeoutMs?: number;
  synthesis?: SynthesisMode;
  systemPrompt?: string;
  outputSchema?: JsonSchema;
  includeText?: boolean;
}

export interface SynthesizeAnswerResult {
  query: string;
  answer: string;
  data?: unknown;
  grounding: GroundingSummary;
  sources: EvidenceSource[];
  citations: Array<Citation & { text?: string }>;
  results?: IndexedResult[];
  meta: Loose & {
    requestId: string;
    provider: "vitna";
    latencyMs: number;
    synthesis: { mode: string; engine: string; model: string | null; grounded: boolean; provider?: string; schemaValidated?: boolean };
    asOf?: string;
    index: Loose;
  };
}

export type AnswerEvent =
  | { event: "started"; data: { requestId: string; query: string; index: string } }
  | { event: "sources"; data: { sources: EvidenceSource[]; citations: Array<Citation & { text?: string }>; index: Loose } }
  | { event: "delta"; data: { text: string } }
  | { event: "grounding"; data: { grounding: GroundingSummary; synthesis: SynthesizeAnswerResult["meta"]["synthesis"] } }
  | { event: "completed"; data: SynthesizeAnswerResult }
  | { event: "error"; data: { error: { code: string; message: string }; meta: { requestId: string; latencyMs: number } } }
  | { event: string; data: Loose };

/** A verbatim quote. Its citation gives its place in the stored text. */
export interface Passage { text: string; citationIds: string[]; fragment?: true }
export interface Citation { id: string; sourceId: string; start: number; end: number; offsetUnit: "unicode_code_points" }
export interface EvidenceSource { id: string; url: string; title: string; [field: string]: unknown }
export interface EvidenceSection { title: string; sourceId: string; passages: Passage[] }
export type CoverageStatus = "matched" | "partial" | "insufficient";

export interface ResearchBrief {
  query: string;
  mode: "extractive";
  answer?: string;
  data?: unknown;
  grounding?: GroundingSummary;
  overview: Passage[];
  sections: EvidenceSection[];
  citations: Citation[];
  sources: EvidenceSource[];
  results: IndexedResult[];
  coverage: Loose & { status: CoverageStatus };
  meta: Loose & { requestId: string };
}

/** Several research responses as one, ids renumbered s1.., c1.., in research's own shape. */
export interface Evidence {
  mode: "extractive";
  overview: Passage[];
  sections: EvidenceSection[];
  citations: Citation[];
  sources: EvidenceSource[];
  coverage: { research: Array<ResearchBrief["coverage"] | null>; omittedPassages: number };
}

/** The caller's OpenAI-compatible chat completions endpoint, such as its vitna-runtime. */
export interface AnswerModel {
  /** For a vitna-runtime, its /v1/chat/completions URL. */
  url: string;
  /** Sent as a bearer token; a local runtime needs none. */
  apiKey?: string;
  /** The lane or model that writes the answer. Default `vitna/search-answer`. */
  answer?: string;
  /** The lane or model that plans queries. Default `vitna/search-plan`. */
  plan?: string;
  /** Per call. Default 800. */
  maxTokens?: number;
  /** Per call, in milliseconds. Default 120,000. */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export interface AnswerOptions extends Omit<SearchResearchOptions, "expand" | "discover" | "synthesize"> {
  model: AnswerModel;
  /** Plan up to three more queries with the plan lane before reading. Default false. */
  plan?: boolean | { maxQueries: number };
  signal?: AbortSignal;
}

export type GroundingReason = "missing_citation" | "unknown_citation" | "invalid_citation" | "unsupported_number" | "unsupported_quote" | "unsupported_name" | "low_overlap";
/** A heading, lead-in, connective or closing makes no claim of its own and needs no citation. */
export type SegmentKind = "heading" | "lead_in" | "connective" | "closing" | "item" | "sentence";

export interface VerifiedSegment {
  index: number;
  kind: SegmentKind;
  /** Without its citation markers. */
  text: string;
  citationIds: string[];
  claim: boolean;
  supported: boolean;
  reasons: GroundingReason[];
  /** The failing token for each reason. */
  details: Array<{ reason: GroundingReason; text: string }>;
  /** The share of the segment's content words found in its passages, where measured. */
  overlap: number | null;
}

export interface AnswerCoverage {
  /** Insufficient when no claim is supported. */
  status: CoverageStatus;
  segments: number;
  supported: number;
  unsupported: number;
  claims: number;
  supportedClaims: number;
  /** The model replied INSUFFICIENT_EVIDENCE alone, rather than writing claims that were refused. */
  abstained: boolean;
}

export interface Verification {
  segments: VerifiedSegment[];
  /** The supported segments, markers removed, Markdown headings and list prefixes kept. */
  supportedText: string;
  coverage: AnswerCoverage;
  evidence: { citations: number; usable: number; invalid: Array<{ id: string; reason: string }> };
  minOverlap: number;
}

export interface GroundedAnswer {
  question: string;
  /** The supported sentences alone, or null when none was supported. */
  answer: string | null;
  /** Every sentence the model wrote, with what the check found. */
  segments: VerifiedSegment[];
  coverage: AnswerCoverage;
  /** The question first, then any planned queries. */
  queries: string[];
  evidence: Evidence;
  generation: {
    lanes: { answer: string; plan?: string };
    calls: Array<{ lane: string; model: string | null; id: string | null }>;
    /** Totals as the endpoint reported them; null when any call reported none. */
    usage: { promptTokens: number | null; completionTokens: number | null; costUsd: number | null };
  };
  meta: { requestIds: string[]; latencyMs: number; expansions: Loose[] };
}

/** What the answering lane replies, alone, when the passages do not answer the question. */
export declare const INSUFFICIENT_EVIDENCE: "INSUFFICIENT_EVIDENCE";
export declare const GROUNDING_REASONS: readonly GroundingReason[];
/** The default minOverlap, chosen on the verifier's development packs. */
export declare const GROUNDING_MIN_OVERLAP: number;
/** Checks an answer against verbatim passages; the same check answer() runs. */
export declare function verifyAnswer(evidence: Evidence | ResearchBrief, answer: string | Array<{ text: string; citationIds?: string[]; kind?: "heading" }>, options?: { minOverlap?: number }): Verification;
/** An answer's headings and sentences, each with the [c1] markers it carries. */
export declare function parseCitedAnswer(text: string, options?: { knownIds?: Set<string> }): Array<{ text: string; citationIds: string[]; kind: "heading" | "item" | "sentence" }>;

export interface SerpContentsOptions extends ContentsOptions {
  /** Verbatim passages up to 500 characters each; `query` chooses passages instead of the search's. */
  excerpts?: boolean | { maxCharacters?: number; query?: string };
}

export interface SerpResultContents {
  status:
    | "ok"
    | "no_text"
    | "robots_disallowed"
    | "noindex"
    | "host_excluded"
    | "unsupported_url"
    | "unsupported_type"
    | "page_unavailable"
    | "page_too_large"
    | "timeout";
  source?: "live" | "stored";
  format?: "pdf";
  partial?: boolean;
  readAt?: string;
  contentChangedAt?: string;
  reusePolicy?: { name: string; url: string };
  totalCharacters?: number;
  text?: string;
  characters?: number;
  truncated?: boolean;
  highlights?: Highlight[];
  excerpts?: Highlight[];
  offsetUnit?: "unicode_code_points";
}

export type SerpGoogleDomain =
  | "google.com" | "google.co.uk" | "google.ca" | "google.com.au" | "google.de"
  | "google.fr" | "google.es" | "google.it" | "google.nl" | "google.be"
  | "google.ch" | "google.at" | "google.se" | "google.no" | "google.dk"
  | "google.pl" | "google.co.jp" | "google.co.kr" | "google.co.in" | "google.com.br"
  | "google.com.mx" | "google.com.sg" | "google.com.hk" | "google.com.tw" | "google.ie";

export type SerpBingEngine =
  | "bing"
  | "bing_news"
  | "bing_images"
  | "bing_videos"
  | "bing_shopping"
  | "bing_local"
  | "bing_maps";

export type SerpGoogleEngine =
  | "google"
  | "google_news"
  | "google_images"
  | "google_videos"
  | "google_shopping"
  | "google_local";

export type SerpEngine = SerpGoogleEngine | SerpBingEngine;

export interface SerpOptions {
  engine?: SerpEngine;
  country?: string;
  gl?: string;
  language?: string;
  hl?: string;
  page?: number;
  offset?: number;
  start?: number;
  /** 1 to 30. Default 5. */
  maxResults?: number;
  num?: number;
  format?: "json" | "html" | "raw";
  fresh?: boolean;
  extras?: boolean;
  udm?: "2" | "7" | "12" | "14" | "28";
  filter?: "0";
  includeOmitted?: boolean;
  keepDoorways?: boolean;
  googleShareMs?: number;
  fallbackEngine?: "bing";
  shape?: "vitna" | "serpapi";
  tbs?: string;
  timeRange?: "hour" | "day" | "week" | "month" | "year";
  type?: "web" | "news" | "images" | "videos" | "shopping" | "local";
  tbm?: "nws" | "isch" | "vid" | "shop" | "lcl";
  uule?: string;
  location?: string;
  googleDomain?: SerpGoogleDomain | string;
  google_domain?: SerpGoogleDomain | string;
  lr?: string;
  cr?: string;
  device?: "desktop" | "mobile";
  safe?: "active" | "off";
  nfpr?: boolean | "0" | "1" | 0 | 1;
  linkResolution?: "complete" | "fast";
  zone?: string;
  data_format?: "parsed_light";
  contents?: SerpContentsOptions;
}

export interface SerpUrlOptions {
  format?: "json" | "html" | "raw";
  fresh?: boolean;
  extras?: boolean;
  includeOmitted?: boolean;
  keepDoorways?: boolean;
  googleShareMs?: number;
  fallbackEngine?: "bing";
  shape?: "vitna" | "serpapi";
  device?: "desktop" | "mobile";
  linkResolution?: "complete" | "fast";
  zone?: string;
  data_format?: "parsed_light";
  contents?: SerpContentsOptions;
}

export interface SerpOrganicResult {
  rank: number;
  title: string;
  link: string;
  description?: string;
  display_link?: string;
  date?: string;
  source?: string;
  favicon?: string;
  snippet_highlighted_words?: string[];
  rich_snippet?: Loose;
  sitelinks?: Array<{ title: string; link: string }>;
  contents?: SerpResultContents;
}

export interface SerpResult {
  general: {
    search_engine: "google" | "bing";
    query: string;
    search_type: string;
    mobile: boolean;
    page_title: string | null;
    timestamp: string;
    requested_country?: string;
    requested_language?: string;
  };
  input: { original_url: string; final_url: string };
  organic: SerpOrganicResult[];
  search_information?: Loose;
  news_results?: Loose[];
  image_results?: Loose[];
  video_results?: Loose[];
  shopping_results?: Loose[];
  answer_box?: Loose;
  knowledge_graph?: Loose;
  ai_overview?: Loose;
  top_stories?: Loose[];
  local_results?: Loose[];
  inline_videos?: Loose[];
  inline_images?: Loose[];
  discussions_and_forums?: Loose[];
  people_also_ask?: string[];
  people_also_ask_details?: Array<{ question: string; snippet?: string; title?: string; link?: string }>;
  related_searches?: string[];
  ads?: Array<{ position: number; title: string; link: string; display_link?: string; snippet?: string }>;
  pagination?: { current_page?: number; next_page_link?: string; previous_page_link?: string; other_pages?: Record<string, string> };
  meta: Loose & { provider: "vitna_serp"; engine: "google" | "bing"; requestId: string; latencyMs: number; count: number };
}

export interface SerpApiResult {
  search_metadata: { id: string; status: "Success" | "Error"; processed_at?: string; total_time_taken?: number; google_url?: string; bing_url?: string };
  search_parameters: Record<string, string>;
  search_information?: Loose;
  ads?: Array<{ position: number; title: string; link: string; displayed_link?: string; description?: string }>;
  answer_box?: Loose;
  knowledge_graph?: Loose;
  ai_overview?: Loose;
  top_stories?: Loose[];
  local_results?: Loose[];
  inline_videos?: Loose[];
  inline_images?: Loose[];
  shopping_results?: Loose[];
  news_results?: Loose[];
  images_results?: Loose[];
  video_results?: Loose[];
  discussions_and_forums?: Loose[];
  related_questions?: Array<{ question: string; snippet?: string; title?: string; link?: string }>;
  organic_results: Array<{
    position: number;
    title: string;
    link: string;
    displayed_link?: string;
    snippet?: string;
    date?: string;
    source?: string;
    favicon?: string;
    snippet_highlighted_words?: string[];
    rich_snippet?: Loose;
    sitelinks?: { inline: Array<{ title: string; link: string }> };
  }>;
  related_searches?: Array<{ query: string }>;
  pagination?: { current?: number; next?: string; previous?: string; other_pages?: Record<string, string> };
  meta: Loose & { requestId: string; engine: "google" | "bing"; latencyMs: number };
}

export interface SerpCollectionOptions {
  engine?: "google";
  country?: string;
  language?: string;
  /** 1 to 100. Default 100. */
  maxResults?: number;
  /** 1 to 10. Default 10. */
  maxPages?: number;
  /** 1,000 to 300,000 ms. Default 300,000. */
  timeoutMs?: number;
  fresh?: boolean;
}

export interface SerpCollectionJob {
  id: string;
  status: JobStatus;
  createdAt?: string;
  updatedAt?: string;
  result?: Loose | null;
  error?: { code: string; retryAfter?: number } | null;
  [field: string]: unknown;
}

export interface SerpBatchPacingOptions {
  /** Minimum delay between launching queries in milliseconds (0 to 60,000). */
  minIntervalMs?: number;
  /** Slow launch rate during peak UTC hours. */
  offPeak?: boolean;
  /** Explicit inter-launch delay during peak UTC hours (0 to 60,000 ms). */
  offPeakDelayMs?: number;
  /** Multiplier applied during peak UTC hours (1 to 10). Default 2. */
  offPeakMultiplier?: number;
  /** Peak UTC window [startHour, endHour] (0..23). Default [13, 22]. */
  peakHoursUtc?: [number, number];
}

export type SerpBatchQuery = string | (SerpOptions & { query?: string; url?: string; tag?: string; id?: string });

export interface SerpBatchOptions {
  engine?: SerpEngine;
  country?: string;
  language?: string;
  type?: "web" | "news" | "images" | "videos" | "shopping" | "local";
  device?: "desktop" | "mobile";
  extras?: boolean;
  fresh?: boolean;
  maxResults?: number;
  shape?: "vitna" | "serpapi";
  safe?: "active" | "off";
  timeRange?: "hour" | "day" | "week" | "month" | "year";
  fallbackEngine?: "bing";
  /** Bounded worker concurrency per batch job (1 to 8). Default 2. */
  concurrency?: number;
  pacing?: SerpBatchPacingOptions;
  /** Overall batch deadline (1,000 to 3,600,000 ms). Default 1,800,000. */
  timeoutMs?: number;
  /** Public HTTPS webhook notified when the batch finishes. */
  webhookUrl?: string;
}

export interface SerpBatchJob extends SerpCollectionJob {
  kind: "batch";
  shape: "vitna" | "serpapi";
  concurrency: number;
  pacing: SerpBatchPacingOptions;
  progress: {
    totalQueries: number;
    completedQueries: number;
    failedQueries: number;
    pendingQueries: number;
  };
  results?: Array<{
    index: number;
    tag?: string;
    query: string;
    engine: "google" | "bing";
    type?: string;
    country?: string;
    device?: "desktop" | "mobile";
    status: string;
    result?: SerpResult | SerpApiResult;
    error?: { code: string };
    latencyMs?: number;
    completedAt?: string;
  }>;
  pagination?: {
    offset: number;
    limit: number;
    total: number;
    nextOffset?: number;
  };
}

export declare class VitnaSearch {
  constructor(options?: SearchClientOptions);
  search(query: string, options?: IndexSearchOptions, request?: RequestOptions): Promise<IndexSearchResult>;
  /** Nearest indexed pages by vector similarity for an already-indexed URL. */
  similar(url: string, options?: SimilarOptions, request?: RequestOptions): Promise<SimilarResult>;
  /** Stored text for a URL search returned; nothing is fetched live. */
  extract(url: string, options?: { maxCharacters?: number }, request?: RequestOptions): Promise<{ page: Loose & { url: string; title: string; text: string; truncated: boolean }; meta: Loose & { requestId: string } }>;
  /** Batch-hydrate stored index contents and optional bounded livecrawl for 1 to 20 URLs via POST /v1/contents. */
  contents(urls: string[], options?: BatchContentsOptions, request?: RequestOptions): Promise<BatchContentsResult>;
  research(query: string, options?: SearchResearchOptions, request?: RequestOptions): Promise<ResearchBrief>;
  /** Server-side grounded answer via POST /v1/answer (extractive, operator model, or BYOK via request.llm). */
  synthesizeAnswer(query: string, options?: SynthesizeAnswerOptions, request?: RequestOptions): Promise<SynthesizeAnswerResult>;
  /** Streaming grounded answer via POST /v1/answer SSE frames. */
  synthesizeAnswerStream(query: string, options?: SynthesizeAnswerOptions, request?: RequestOptions): AsyncGenerator<AnswerEvent, void, void>;
  /** A coverage-expansion job a search or research request queued. */
  job(id: string, request?: RequestOptions): Promise<{ job: Loose & { id: string; status: string } }>;
  serp(query: string, options: SerpOptions & { format: "html" | "raw"; shape?: undefined; data_format?: undefined }, request?: RequestOptions): Promise<string>;
  serp(query: string, options: SerpOptions & { shape: "serpapi" }, request?: RequestOptions): Promise<SerpApiResult>;
  serp(query: string, options?: SerpOptions, request?: RequestOptions): Promise<SerpResult>;
  serpBing(query: string, options: Omit<SerpOptions, "engine"> & { engine?: SerpBingEngine; format: "html" | "raw"; shape?: undefined; data_format?: undefined }, request?: RequestOptions): Promise<string>;
  serpBing(query: string, options: Omit<SerpOptions, "engine"> & { engine?: SerpBingEngine; shape: "serpapi" }, request?: RequestOptions): Promise<SerpApiResult>;
  serpBing(query: string, options?: Omit<SerpOptions, "engine"> & { engine?: SerpBingEngine }, request?: RequestOptions): Promise<SerpResult>;
  serpUrl(url: string, options: SerpUrlOptions & { format: "html" }, request?: RequestOptions): Promise<string>;
  serpUrl(url: string, options: SerpUrlOptions & { format: "raw"; shape?: undefined; data_format?: undefined }, request?: RequestOptions): Promise<SerpResult | string>;
  serpUrl(url: string, options: SerpUrlOptions & { shape: "serpapi" }, request?: RequestOptions): Promise<SerpApiResult>;
  serpUrl(url: string, options?: SerpUrlOptions, request?: RequestOptions): Promise<SerpResult>;
  startSerpCollection(query: string, options?: SerpCollectionOptions, request?: RequestOptions): Promise<{ job: SerpCollectionJob }>;
  startSerpBatch(queries: SerpBatchQuery[], options?: SerpBatchOptions, request?: RequestOptions): Promise<{ job: SerpBatchJob }>;
  serpJob(id: string, request?: RequestOptions & { offset?: number; limit?: number; includeResults?: boolean }): Promise<{ job: SerpCollectionJob | SerpBatchJob }>;
  cancelSerpJob(id: string, request?: RequestOptions): Promise<{ job: SerpCollectionJob | SerpBatchJob }>;
  waitForSerpJob(id: string, options?: WaitOptions): Promise<{ job: SerpCollectionJob | SerpBatchJob }>;
  status(request?: RequestOptions): Promise<Loose>;
  indexes(request?: RequestOptions): Promise<{ client: string; indexes: Array<Loose & { id: string }> }>;
  /** A grounded answer: written by the caller's own endpoint from verbatim passages, each sentence checked. */
  answer(question: string, options: AnswerOptions): Promise<GroundedAnswer>;
  /** Any route under /v1/, for one this client does not name yet. */
  request<T = unknown>(method: "GET" | "POST" | "DELETE", path: string, options?: { body?: unknown; query?: Record<string, string | number | boolean | string[] | undefined> } & RequestOptions): Promise<T>;
}

// ---- Vitna Unblocker ----

export interface UnblockClientOptions {
  /** An Unblocker key, `vitna_unblock_...`, or the org's platform key, `vitna_key_...`. Defaults to VITNA_UNBLOCK_KEY, then VITNA_KEY. */
  apiKey?: string;
  /** Defaults to https://unblock.vitna.ai. */
  baseUrl?: string;
  fetch?: typeof fetch;
  /** Retries of a 429, and of a GET or DELETE after a network failure or a 502, 503 or 504. Default 2. */
  maxRetries?: number;
  /** Per request, in milliseconds. Default 60,000. */
  timeoutMs?: number;
}

export interface UnblockOptions extends PageControls<BrowserAction> {
  /** Default "json". */
  output?: "json" | "html" | "text";
}

export interface UnblockChallengeInfo {
  detected: boolean;
  vendor?: string | null;
  cleared?: boolean;
  waitedMs?: number;
  interactions?: number;
  verificationRequests?: number;
}

export interface UnblockJsonContent {
  html: string;
  text: string;
  links: string[];
  data?: unknown;
}

export interface UnblockResult<Content = UnblockJsonContent | string> {
  url: string;
  finalUrl: string;
  statusCode: number;
  contentType: string;
  title: string;
  output: "json" | "html" | "text";
  content: Content;
  meta: {
    requestId: string;
    delivered: boolean;
    rendered?: boolean;
    durationMs: number;
    attempts: Array<Loose & { attempt: number; outcome: string }>;
    network?: Loose;
    challenge?: UnblockChallengeInfo;
  };
}

export interface UnblockSloSummary {
  windowMs: number;
  requests: number;
  delivered: number;
  deliveryRate: number | null;
  challengeRate: number | null;
  p50Ms: number | null;
  p95Ms: number | null;
  hostHintHits: number;
  activeHostHints: number;
}

export interface UnblockWarmPoolStats {
  enabled: boolean;
  chromium: { ready: number; activeContexts: number; uses: number; launching: number };
  camoufox: { ready: number; max: number; activeContexts: number; launching: number };
  retiring: number;
  hits: number;
  misses: number;
  crashes: number;
  recycled: number;
  ephemeral: number;
}

export interface UnblockStatus {
  service: "vitna-unblocker";
  version: string;
  client: string;
  plan?: string;
  limits: Loose & { requestsPerMinute: number; requestsPerDay: number; maxConcurrent: number; timeoutMs: number };
  usage: Loose;
  quotaStorage: string;
  quotaSharedAcrossProcesses: boolean;
  billing: string;
  engines: Loose;
  capabilities: { persistentSessions: boolean; browserActions: readonly string[] };
  inFlight: number;
  waiting?: number;
  slo: UnblockSloSummary;
  warmPool?: UnblockWarmPoolStats;
}

export declare class VitnaUnblocker {
  constructor(options?: UnblockClientOptions);
  unblock(url: string, options: UnblockOptions & { output: "html" | "text" }, request?: RequestOptions): Promise<UnblockResult<string>>;
  unblock(url: string, options?: UnblockOptions & { output?: "json" }, request?: RequestOptions): Promise<UnblockResult<UnblockJsonContent>>;
  unblock(url: string, options?: UnblockOptions, request?: RequestOptions): Promise<UnblockResult>;
  clearSession(session: string, request?: RequestOptions): Promise<Loose & { session: string }>;
  status(request?: RequestOptions): Promise<UnblockStatus>;
  /** Any route under /v1/, for one this client does not name yet. */
  request<T = unknown>(method: "GET" | "POST" | "DELETE", path: string, options?: { body?: unknown; query?: Record<string, string | number | boolean | string[] | undefined> } & RequestOptions): Promise<T>;
}

// ---- Keystroke Speculation (0.5-second agent) ----

export interface SpeculativeIndexEntry {
  href: string;
  title: string;
  heading: string | null;
  label: string;
  summary: string;
  text: string;
}

export interface ScoredCandidate extends SpeculativeIndexEntry {
  pageHref: string;
  pageSummary: string;
  probability: number;
  score: number;
  matchedCount: number;
  coverage: number;
}

export interface EntryDecision {
  choice: string;
  confidence: number;
  probabilities: Record<string, number>;
  candidates: ScoredCandidate[];
  selectedEntries: ScoredCandidate[];
  substantiveTerms: string[];
  rawTerms: string[];
}

export interface SourceDecision {
  choice: "docs_index" | "api_reference" | "both" | "neither";
  confidence: number;
  probabilities: Record<"docs_index" | "api_reference" | "both" | "neither", number>;
  reason: string;
}

export interface RouteDecision {
  tier: "light" | "standard" | "strong" | string;
  model: string;
  effort: string;
  taskClass: string;
  difficulty: number;
  adjusted: number;
  precision: number;
  reasons: Array<{ id: string; points: number }>;
  why: string[];
  attempts: Array<{ model: string; effort: string }>;
  outputTokens: number;
  turnUsd: number;
  knowledgeFastPath: boolean;
  sourceMode: SourceDecision["choice"];
}

export interface StagedContextBlock extends SpeculativeIndexEntry {
  pageHref: string;
  probability: number;
}

export interface SpeculationResult {
  question: string;
  normalizedKey: string;
  decisionMs: number;
  speculationCostUsd: 0;
  keystrokesSentExternally: 0;
  entry: EntryDecision;
  source: SourceDecision;
  route: RouteDecision;
  stagedContext: StagedContextBlock[];
}

export interface CachedSpeculationRecord extends SpeculationResult {
  speculationIndex: number;
  fromCache: boolean;
}

export interface SpeculationResolution {
  prepared: SpeculationResult;
  cacheHit: boolean;
  matchType: "exact" | "same_entries" | "cold";
  speculationCount: number;
  waterfallAtSubmitMs: number;
}

export interface BenchmarkReceipt {
  speculationCount: number;
  cacheHit: boolean;
  savedAtSubmitMs: number;
  vitna: {
    label: string;
    decisionPerPauseMs: number;
    prefetchMs: number;
    waterfallAtEnterMs: number;
    generationTtftMs: number;
    perceivedTotalMs: number;
    speculationCostUsd: 0;
    externalKeystrokeLeakage: string;
  };
  sanityJev: {
    label: string;
    decisionPerPauseMs: number;
    singleChoiceMs: number;
    prefetchMs: number;
    waterfallAtEnterMs: number;
    generationTtftMs: number;
    perceivedTotalMs: number;
    speculationCostUsd: number;
    externalKeystrokeLeakage: string;
  };
  traditional: {
    label: string;
    decisionPerPauseMs: number;
    prefetchMs: number;
    waterfallAtEnterMs: number;
    generationTtftMs: number;
    perceivedTotalMs: number;
  };
  jevShadow: unknown;
}

export interface GroundedSynthesis {
  status: "grounded" | "withheld";
  headline: string;
  body: string[];
  codeBlock: { lang?: string; code: string } | null;
  table: { head: string[]; rows: string[][] } | null;
  citations: Array<{
    href: string;
    pageHref: string;
    label: string;
    title: string;
    probability: number;
  }>;
}

export declare const SANITY_BENCHMARK: Readonly<{
  haikuToolCallMs: 1328;
  jevSingleChoiceMs: 282;
  jevBundled3QuestionMs: 340;
  kbFetchMs: 500;
  cerebrasTtftMs: 350;
  speculationCostUsd: 0.00008;
  debounceMs: 250;
}>;

/** The longest question the speculator reads, in characters; longer input is cut to it. */
export declare const MAX_QUESTION_CHARS: number;
export declare const QUESTION_STOP_WORDS: Set<string>;
export declare function questionTerms(question: string): { rawTerms: string[]; substantiveTerms: string[] };
export declare function scoreEntries(index: SpeculativeIndexEntry[], question: string): EntryDecision;
export declare function chooseSource(selectedEntries: Array<{ href: string; pageHref: string; label: string }>, question: string, taskClass: string): SourceDecision;
export declare function routeQuestion(question: string, entryDecision: { choice: string; confidence: number; selectedEntries: ScoredCandidate[] }, sourceDecision: { choice: SourceDecision["choice"] }, config?: unknown): RouteDecision;
export declare function speculateDocs(index: SpeculativeIndexEntry[], question: string, options?: { config?: unknown }): SpeculationResult;
export declare function buildBenchmarkReceipt(params: { decisionMs: number; prefetchMs?: number; generationTtftMs?: number; speculationCount?: number; cacheHit?: boolean; jevShadow?: unknown }): BenchmarkReceipt;
export declare function synthesizeGroundedAnswer(question: string, speculation: SpeculationResult, pageDetailsByHref?: Record<string, { title: string; summary: string; paragraphs?: string[]; codeBlocks?: Array<{ lang?: string; code: string }>; tables?: Array<{ head: string[]; rows: string[][] }> }>): GroundedSynthesis;

export declare class SpeculationCache {
  readonly maxEntries: number;
  speculationCount: number;
  totalDecisionMs: number;
  constructor(maxEntries?: number);
  static keyOf(question: string): string;
  speculate(index: SpeculativeIndexEntry[], question: string, options?: { config?: unknown }): CachedSpeculationRecord | null;
  resolveAtSubmit(index: SpeculativeIndexEntry[], question: string, options?: { config?: unknown }): SpeculationResolution;
  reset(): void;
}

export interface VitnaIntelligenceOptions {
  /** Optional bearer token (public intelligence endpoints are keyless). */
  apiKey?: string | null;
  /** Defaults to https://vitna.ai. */
  baseUrl?: string;
  fetch?: typeof fetch;
  maxRetries?: number;
  timeoutMs?: number;
}

export interface TapeQueryOptions extends RequestOptions {
  currency?: string;
  provider?: string;
  model?: string;
}

export interface SpreadsQueryOptions extends RequestOptions {
  currency?: string;
}

export interface SkuHistoryQueryOptions extends RequestOptions {
  since?: string;
  until?: string;
  currency?: string;
}

export interface EventsQueryOptions extends RequestOptions {
  kind?: string;
  provider?: string;
  class?: string;
  since?: string;
  limit?: number;
}

export interface SwitchedOffQueryOptions extends RequestOptions {
  model?: string;
  provider?: string;
}

export declare class VitnaIntelligence {
  constructor(options?: VitnaIntelligenceOptions);
  request<T = Record<string, unknown>>(method: "GET" | "POST" | "DELETE", path: `/api/v1/${string}`, options?: RequestOptions & { body?: unknown; query?: Record<string, unknown> }): Promise<T>;
  markets(request?: RequestOptions): Promise<Record<string, unknown>>;
  tape(componentClass: string, options?: TapeQueryOptions): Promise<Record<string, unknown>>;
  spreads(componentClass: string, product: string, options?: SpreadsQueryOptions): Promise<Record<string, unknown>>;
  skuHistory(slug: string, options?: SkuHistoryQueryOptions): Promise<Record<string, unknown>>;
  snapshot(request?: RequestOptions): Promise<Record<string, unknown>>;
  rates(request?: RequestOptions): Promise<Record<string, unknown>>;
  providers(request?: RequestOptions): Promise<Record<string, unknown>>;
  provider(id: string, request?: RequestOptions): Promise<Record<string, unknown>>;
  terms(request?: RequestOptions): Promise<Record<string, unknown>>;
  providerTerms(id: string, request?: RequestOptions): Promise<Record<string, unknown>>;
  litellmModelPrices(request?: RequestOptions): Promise<Record<string, unknown>>;
  events(options?: EventsQueryOptions): Promise<Record<string, unknown>>;
  switchedOff(options?: SwitchedOffQueryOptions): Promise<Record<string, unknown>>;
  attestations(request?: RequestOptions): Promise<Record<string, unknown>>;
  proof(observationId: string | number, request?: RequestOptions): Promise<Record<string, unknown>>;
  citation(observationId: string | number, request?: RequestOptions): Promise<Record<string, unknown>>;
  evidence(sha256: string, request?: RequestOptions): Promise<Record<string, unknown>>;
  keys(request?: RequestOptions): Promise<Record<string, unknown>>;
  quoteCheck(payload: Record<string, unknown>, request?: RequestOptions): Promise<Record<string, unknown>>;
  reconcile(payload: Record<string, unknown>, request?: RequestOptions): Promise<Record<string, unknown>>;
  decide(payload: Record<string, unknown>, request?: RequestOptions): Promise<Record<string, unknown>>;
  health(request?: RequestOptions): Promise<Record<string, unknown>>;
  sourcesHealth(request?: RequestOptions): Promise<Record<string, unknown>>;
}

export interface CreateVitnaOptions {
  /** Unified platform key (`vitna_key_...`) shared across Web, Search, and Unblocker. */
  apiKey?: string;
  webKey?: string;
  searchKey?: string;
  unblockerKey?: string;
  baseUrl?: string;
  webBaseUrl?: string;
  searchBaseUrl?: string;
  unblockerBaseUrl?: string;
  intelligenceBaseUrl?: string;
  fetch?: typeof fetch;
  maxRetries?: number;
  timeoutMs?: number;
}

export interface VitnaSuite {
  readonly web: Vitna;
  readonly search: VitnaSearch;
  readonly unblocker: VitnaUnblocker;
  readonly intelligence: VitnaIntelligence;
}

export declare function createVitna(options?: CreateVitnaOptions): VitnaSuite;

// ---- First-party Agent Framework Tool Adapters ----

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

export type {
  VitnaToolName,
  JsonSchemaObject,
  VitnaTool,
  CreateVitnaToolsOptions,
  OpenAIChatToolDefinition,
  OpenAIFunctionTool,
  OpenAIResponsesToolDefinition,
  AnthropicToolDefinition,
  AnthropicTool,
  McpToolDefinition,
  VercelAIToolDefinition,
  VercelAITool,
  ToolExecutionResult,
  OpenAIChatToolCall,
  OpenAIResponsesToolCall,
  OpenAIChatToolResultMessage,
  OpenAIResponsesToolOutput,
  AnthropicToolUseBlock,
  AnthropicToolResultBlock,
} from "./tools.mjs";

