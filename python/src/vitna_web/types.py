"""Types for the Vitna Web API client.

Option dictionaries use the API's own field names, as the JSON body does.
The client also takes each field as a keyword argument in snake case
(``maxCharacters`` as ``max_characters``). tests/sdk-python.test.mjs compares
these option types with the API's contract (platform/web/contract.mjs), so the
two cannot drift.
"""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional, TypedDict, Union

# ---- Shared request fields ----


class ScrollBy(TypedDict, total=False):
    type: Literal["scroll"]
    y: int
    x: int


class ScrollScreen(TypedDict, total=False):
    type: Literal["scroll"]
    direction: Literal["up", "down"]
    selector: str


class Wait(TypedDict, total=False):
    type: Literal["wait"]
    milliseconds: int
    selector: str


class Click(TypedDict, total=False):
    type: Literal["click"]
    selector: str
    all: bool


class Write(TypedDict, total=False):
    type: Literal["write"]
    text: str
    selector: str


class Press(TypedDict):
    type: Literal["press"]
    key: str


BrowserAction = Union[ScrollBy, ScrollScreen, Wait, Click, Write, Press]


class ScreenshotStep(TypedDict, total=False):
    type: Literal["screenshot"]
    fullPage: bool
    format: Literal["png", "jpeg"]


class ScrapeStep(TypedDict):
    type: Literal["scrape"]


# Steps that capture the page partway through a sequence: read and scrape only.
OutputAction = Union[ScreenshotStep, ScrapeStep]
PiiKind = Literal["email", "phone", "card", "iban", "ssn", "ip"]
# True takes out every kind; a list takes out those.
Redaction = Union[Literal[True], List[PiiKind]]
# "scan" reports what could steer a model reading the page; "strip" also
# removes invisible characters from the content.
InjectionMode = Literal["scan", "strip"]
RenderMode = Union[bool, Literal["auto"]]

class Viewport(TypedDict):
    width: int
    height: int


# Only these two headers; the name of the first is not an identifier.
Headers = TypedDict("Headers", {"accept-language": str, "dnt": Literal["0", "1"]}, total=False)


class _PageBase(TypedDict, total=False):
    """How a page is fetched and rendered."""

    render: RenderMode
    waitFor: str
    timeoutMs: int
    retries: int
    country: str
    session: str
    language: str
    viewport: Viewport
    headers: Headers
    network: Literal["auto", "datacenter", "isp", "residential"]
    persistSession: bool
    allowFormPost: bool
    allowAuthPost: bool
    allowedOrigins: List[str]


# A TypedDict cannot narrow a key it inherits, so the steps live here: read and
# scrape take output steps too (ScrapeOptions), every other route these.
class PageControls(_PageBase, total=False):
    actions: List[BrowserAction]


class Discovery(TypedDict, total=False):
    """Where a map, a crawl or a multi-page extraction may go."""

    maxPages: int
    maxDepth: int
    maxBreadth: int
    includePaths: List[str]
    excludePaths: List[str]
    pathMatch: Literal["substring", "regex"]
    crawlEntireDomain: bool
    includeSubdomains: bool
    allowedDomains: List[str]
    sitemap: Literal["skip", "include", "only"]
    sitemapUrls: List[str]
    maxSitemaps: int
    searchQuery: str
    searchLimit: int
    maxConcurrency: int
    delayMs: int
    respectRobotsTxt: bool


JsonSchema = Dict[str, Any]
Selectors = Dict[str, Union[str, Dict[str, str]]]


class Extraction(TypedDict, total=False):
    schema: JsonSchema
    selectors: Selectors
    prompt: str


class HighlightsConfig(TypedDict, total=False):
    query: str
    maxCharacters: int


HighlightsOption = Union[bool, HighlightsConfig]


class MeaningfulChangeConfig(TypedDict, total=False):
    minChangedRatio: float
    prompt: str


MeaningfulChangeOption = Union[bool, MeaningfulChangeConfig]


class SearchScrapeOptions(TypedDict, total=False):
    format: Literal["markdown", "text", "html"]
    maxCharacters: int
    onlyMainContent: bool
    includeTags: List[str]
    excludeTags: List[str]
    render: RenderMode
    waitFor: str
    timeoutMs: int
    retries: int
    country: str
    session: str
    language: str
    viewport: Viewport
    headers: Headers
    injection: InjectionMode
    redact: Redaction
    highlights: HighlightsOption
    summary: Union[bool, Dict[str, Any]]
    question: str
    extract: Extraction


class JobDelivery(TypedDict, total=False):
    jobTimeoutMs: int
    webhookUrl: str


# ---- Options per route ----


OcrMode = Literal["off", "auto", "force"]


class ScrapeOptions(_PageBase, total=False):
    actions: List[Union[BrowserAction, OutputAction]]
    format: Literal["markdown", "text", "html"]
    maxCharacters: int
    onlyMainContent: bool
    includeTags: List[str]
    excludeTags: List[str]
    extract: Extraction
    highlights: HighlightsOption
    summary: Union[bool, Dict[str, Any]]
    question: str
    injection: InjectionMode
    redact: Redaction
    ocr: OcrMode


class BatchScrapeOptions(ScrapeOptions, total=False):
    pass


class StartBatchScrapeOptions(BatchScrapeOptions, JobDelivery, total=False):
    pass


class SearchOptions(TypedDict, total=False):
    queries: List[str]
    index: str
    maxResults: int
    domains: List[str]
    excludeDomains: List[str]
    maxAgeDays: int
    startCrawlDate: str
    endCrawlDate: str
    asOf: str
    timeoutMs: int
    relevanceMode: Literal["balanced", "strict"]
    ranking: Literal["lexical", "semantic"]
    effort: Literal["turbo", "fast", "balanced", "deep"]
    minScore: float
    webFallback: WebFallbackMode
    includeText: List[str]
    excludeText: List[str]
    contents: ContentsOptions
    scrape: Union[bool, SearchScrapeOptions]


class MapOptions(PageControls, Discovery, total=False):
    pass


class CrawlOptions(PageControls, Discovery, total=False):
    format: Literal["markdown", "text", "html"]
    maxCharacters: int
    onlyMainContent: bool
    includeTags: List[str]
    excludeTags: List[str]
    extract: Extraction
    highlights: HighlightsOption
    summary: Union[bool, Dict[str, Any]]
    question: str
    jobTimeoutMs: int
    injection: InjectionMode
    redact: Redaction
    ocr: OcrMode


class ExtractOptions(PageControls, Discovery, Extraction, total=False):
    url: str
    urls: List[str]
    recipe: str
    autoHeal: bool
    redact: Redaction


class StartExtractOptions(ExtractOptions, JobDelivery, total=False):
    pass


class ScreenshotOptions(PageControls, total=False):
    format: Literal["png", "jpeg"]
    width: int
    height: int
    fullPage: bool


class PdfOptions(PageControls, total=False):
    width: int
    height: int
    pageRanges: str
    scale: float
    printBackground: bool


DocumentKind = Literal["pdf", "docx", "xlsx", "pptx"]


class DocumentsOptions(PageControls, total=False):
    """The documents a page links to: which kinds (default pdf), how many to download (1 to 20, default 10), and whether to download them."""

    kinds: List[DocumentKind]
    maxFiles: int
    download: bool


class ProductOptions(PageControls, total=False):
    pass


class CompanyOptions(PageControls, total=False):
    pass


class CatalogOptions(TypedDict, total=False):
    maxProducts: int


class StartCatalogOptions(CatalogOptions, JobDelivery, total=False):
    pass


class CareersOptions(TypedDict, total=False):
    maxJobs: int
    descriptions: bool


IrKind = Literal["presentation", "press_release", "financial_report", "transcript", "webcast", "other"]


DiffMode = Literal["prose", "pricing", "policy", "risk_factors"]


class DiffOptions(TypedDict, total=False):
    beforeUrl: str
    beforeText: str
    afterUrl: str
    afterText: str
    mode: DiffMode
    maxChanges: int
    render: RenderMode
    timeoutMs: int
    retries: int
ParseFormat = Literal["structured", "markdown", "both"]


class ParseOptions(TypedDict, total=False):
    url: str
    documentBase64: str
    filename: str
    kind: Literal["pdf", "docx", "xlsx", "pptx"]
    format: ParseFormat
    maxPages: int
    maxCharacters: int
    render: RenderMode
    ocr: OcrMode
    timeoutMs: int


class StartParseOptions(ParseOptions, JobDelivery, total=False):
    pass


EntityModule = Literal["profile", "careers", "ir", "infra", "filings", "news"]


GridStrategy = Literal["entity", "search", "verify", "source"]


class GridDiscoverOptions(TypedDict, total=False):
    query: str
    entityType: Literal["company", "person", "paper", "product", "organization", "any"]
    count: int
    maxEntities: int
    criteria: List[Union[str, Dict[str, Any]]]
    domains: List[str]
    excludeDomains: List[str]
    queries: List[str]
    index: str
    asOf: str


class GridBudgetOptions(TypedDict, total=False):
    maxSearches: int
    maxVerifications: int
    maxDurationMs: int


class GridSaveDatasetOptions(TypedDict, total=False):
    name: str
    intervalSeconds: int
    retainRuns: int


class GridOptions(TypedDict, total=False):
    entities: List[Dict[str, Any]]
    discover: GridDiscoverOptions
    budget: GridBudgetOptions
    maxEntities: int
    saveDataset: Union[bool, GridSaveDatasetOptions]
    datasetId: str
    columns: List[Dict[str, Any]]
    concurrency: int
    timeoutMs: int


class StartGridOptions(GridOptions, JobDelivery, total=False):
    pass


class EntityOptions(TypedDict, total=False):
    name: str
    ticker: str
    modules: List[EntityModule]
    maxItems: int
    timeoutMs: int


class IrOptions(TypedDict, total=False):
    kinds: List[IrKind]
    maxItems: int
    followSections: bool
    render: RenderMode
    timeoutMs: int
    retries: int


class ResearchOptions(TypedDict, total=False):
    maxSources: int
    urls: List[str]
    followLinks: bool
    answer: bool
    synthesis: Literal["auto", "native", "llm"]
    render: RenderMode
    timeoutMs: int
    maxRounds: int
    maxQueries: int
    maxPages: int
    planQueries: bool
    schema: JsonSchema


class StartResearchOptions(ResearchOptions, JobDelivery, total=False):
    pass


class VerifyOptions(TypedDict, total=False):
    urls: List[str]
    query: str
    maxSources: int
    minOverlap: float
    render: RenderMode
    timeoutMs: int
    retries: int


class MonitorOptions(PageControls, total=False):
    kind: Literal["page", "web"]
    url: str
    query: str
    maxResults: int
    domains: List[str]
    excludeDomains: List[str]
    ranking: Literal["lexical", "semantic"]
    goal: str
    dedup: Literal["story", "url"]
    maxAgeDays: int
    minSnippetCharacters: int
    summarize: bool
    schema: JsonSchema
    meaningfulChange: MeaningfulChangeOption
    diffMode: DiffMode
    minMateriality: float
    intervalSeconds: int
    webhookUrl: str
    selectors: Selectors
    recipe: str


# ---- Results ----


class Meta(TypedDict):
    requestId: str
    durationMs: int


class PageMetadata(TypedDict, total=False):
    description: Optional[str]
    language: Optional[str]
    document: Dict[str, Any]


class InjectionFinding(TypedDict):
    kind: str
    severity: Literal["low", "medium", "high"]
    #: "content", "characters", "hidden_text", "comment", "attribute" or "meta".
    where: str
    inContent: bool
    excerpt: str


class _InjectionReport(TypedDict):
    risk: Literal["none", "low", "medium", "high"]
    findings: List[InjectionFinding]


class InjectionReport(_InjectionReport, total=False):
    #: With "strip": invisible characters removed from the content.
    stripped: int


RedactionCounts = Dict[PiiKind, int]


class _Highlight(TypedDict):
    text: str
    start: int
    end: int


class Highlight(_Highlight, total=False):
    fragment: Literal[True]


class _PageDocument(TypedDict):
    url: str
    title: str
    format: Literal["markdown", "text", "html"]
    content: str
    links: List[str]
    metadata: PageMetadata
    truncated: bool


class PageDocument(_PageDocument, total=False):
    highlights: List[Highlight]
    offsetUnit: Literal["unicode_code_points"]
    data: Dict[str, Any]
    extraction: Dict[str, Any]
    extractionEngine: Dict[str, Any]
    extractError: str
    answer: str
    answerEngine: Dict[str, Any]
    answerError: str
    redacted: RedactionCounts
    injection: InjectionReport


class CapturedImage(TypedDict):
    index: int
    contentType: Literal["image/png", "image/jpeg"]
    base64: str
    bytes: int


class _CapturedPage(TypedDict):
    index: int
    url: str
    title: str
    format: Literal["markdown", "text", "html"]
    content: str
    links: List[str]
    truncated: bool


class CapturedPage(_CapturedPage, total=False):
    injection: InjectionReport


class ActionCaptures(TypedDict):
    """What screenshot and scrape steps captured, each with its step's index."""

    screenshots: List[CapturedImage]
    scrapes: List[CapturedPage]


class _ScrapeResult(PageDocument):
    meta: Meta


class ScrapeResult(_ScrapeResult, total=False):
    actions: ActionCaptures


class BatchScrapeResult(TypedDict):
    urls: List[str]
    pages: List[Dict[str, Any]]
    errors: List[Dict[str, Any]]
    counts: Dict[str, int]
    truncated: bool
    meta: Meta


class _SearchHit(TypedDict):
    url: str
    title: str
    snippet: str


class SearchHit(_SearchHit, total=False):
    scrape: Dict[str, Any]


class SearchResult(TypedDict):
    query: str
    ranking: Literal["lexical", "semantic"]
    results: List[SearchHit]
    engine: Optional[Dict[str, Any]]
    meta: Meta


class MapResult(TypedDict):
    url: str
    urls: List[str]
    truncated: bool
    meta: Meta


class PageError(TypedDict):
    url: str
    code: str


class _ExtractResult(TypedDict):
    url: str
    urls: List[str]
    data: Dict[str, Any]
    errors: List[PageError]
    meta: Meta


class ExtractResult(_ExtractResult, total=False):
    rows: List[Dict[str, Any]]
    extraction: Dict[str, Any]
    extractionEngine: Dict[str, Any]
    redacted: RedactionCounts


class Artifact(TypedDict):
    contentType: str
    base64: str
    bytes: int


class CaptureResult(TypedDict):
    url: str
    title: str
    artifact: Artifact
    meta: Meta


class DocumentLink(TypedDict, total=False):
    url: str
    text: str


class _DownloadedDocument(TypedDict):
    url: str
    kind: DocumentKind
    contentType: str
    bytes: int
    sha256: str
    base64: str


class DownloadedDocument(_DownloadedDocument, total=False):
    finalUrl: str
    text: str
    filename: str


class DocumentsResult(TypedDict):
    url: str
    found: List[DocumentLink]
    documents: List[DownloadedDocument]
    errors: List[PageError]
    truncated: bool
    meta: Meta


JobStatus = Literal["queued", "running", "completed", "failed", "cancelled"]


class _TaskJob(TypedDict):
    id: str
    kind: str
    status: JobStatus
    createdAt: str
    updatedAt: str
    startedAt: Optional[str]
    finishedAt: Optional[str]
    jobTimeoutMs: int
    progress: Dict[str, Any]
    result: Optional[Dict[str, Any]]
    resultBytes: int
    resultAvailable: bool
    error: Optional[Dict[str, Any]]
    webhook: Dict[str, Any]


class TaskJob(_TaskJob, total=False):
    """An extraction, batch, research, catalog or backfill job."""

    queuedUntil: str
    recovery: Dict[str, Any]
    meta: Meta


class _CrawlJob(TypedDict):
    id: str
    kind: Literal["crawl"]
    status: JobStatus
    url: str
    createdAt: str
    updatedAt: str
    maxPages: int
    maxDepth: int
    maxBreadth: int
    jobTimeoutMs: int
    format: Literal["markdown", "text", "html"]
    pages: List[Dict[str, Any]]
    errors: List[PageError]
    counts: Dict[str, int]
    truncated: bool


class CrawlJob(_CrawlJob, total=False):
    truncationReason: str
    recovery: Dict[str, Any]
    pagination: Dict[str, Any]
    meta: Meta


Job = Union[TaskJob, CrawlJob]


class ResearchEvent(TypedDict):
    event: str
    data: Any


# ---- Vitna Search & Grounded Answering ----


ByokLlmProvider = Literal["openai", "openrouter", "together", "groq", "fireworks", "deepseek", "xai"]
LivecrawlMode = Literal["never", "fallback", "preferred", "always"]
SynthesisMode = Literal["auto", "llm", "extractive"]


class ByokLlmConfig(TypedDict, total=False):
    provider: ByokLlmProvider
    url: str
    model: str
    apiKey: str
    api_key: str


class TextLimitOptions(TypedDict, total=False):
    maxCharacters: int
    maxTokens: int


class QueriedContentOptions(TypedDict, total=False):
    maxCharacters: int
    maxTokens: int
    query: str


class ContentsExtrasOptions(TypedDict, total=False):
    links: int
    imageLinks: int


class ContentsOptions(TypedDict, total=False):
    text: Union[bool, TextLimitOptions]
    highlights: Union[bool, QueriedContentOptions]
    excerpts: Union[bool, QueriedContentOptions]
    summary: Union[bool, QueriedContentOptions]
    extras: ContentsExtrasOptions
    subpages: int
    subpageTarget: Union[str, List[str]]
    livecrawl: LivecrawlMode
    livecrawlTimeoutMs: int
    maxTotalCharacters: int
    maxTotalTokens: int
    injection: InjectionMode
    snapshotAsOf: str


class SerpContentsOptions(ContentsOptions, total=False):
    pass


WebFallbackMode = Literal["off", "auto", "always"]


class BatchContentsOptions(ContentsOptions, total=False):
    index: str
    query: str
    asOf: str


class IndexSearchOptions(TypedDict, total=False):
    queries: List[str]
    index: str
    category: str
    mode: Literal["index"]
    provider: Literal["auto", "vitna", "brave", "exa", "tavily"]
    fallback: bool
    maxResults: int
    retrieval: Literal["keyword", "semantic", "hybrid"]
    minScore: float
    webFallback: WebFallbackMode
    includeText: List[str]
    excludeText: List[str]
    effort: Literal["turbo", "fast", "balanced", "deep"]
    rerank: bool
    relevanceMode: Literal["balanced", "strict"]
    additionalQueries: List[str]
    domains: List[str]
    excludeDomains: List[str]
    maxAgeDays: int
    startCrawlDate: str
    endCrawlDate: str
    asOf: str
    startPublishedDate: str
    endPublishedDate: str
    contents: ContentsOptions
    expand: bool
    discover: bool
    urls: List[str]


class SimilarOptions(TypedDict, total=False):
    index: str
    category: str
    maxResults: int
    minScore: float
    domains: List[str]
    excludeDomains: List[str]
    maxAgeDays: int
    startCrawlDate: str
    endCrawlDate: str
    startPublishedDate: str
    endPublishedDate: str
    contents: ContentsOptions


class SearchExtractOptions(TypedDict, total=False):
    maxCharacters: int


class SearchResearchOptions(TypedDict, total=False):
    maxSources: int
    maxCharacters: int
    domains: List[str]
    excludeDomains: List[str]
    maxAgeDays: int
    expand: bool
    discover: bool
    synthesize: Union[bool, SynthesisMode]
    outputSchema: JsonSchema


class SynthesizeAnswerOptions(TypedDict, total=False):
    index: str
    category: str
    maxSources: int
    maxCharacters: int
    effort: Literal["fast", "balanced", "deep"]
    retrieval: Literal["keyword", "semantic", "hybrid"]
    minScore: float
    webFallback: WebFallbackMode
    domains: List[str]
    excludeDomains: List[str]
    maxAgeDays: int
    startCrawlDate: str
    endCrawlDate: str
    startPublishedDate: str
    endPublishedDate: str
    asOf: str
    livecrawl: LivecrawlMode
    livecrawlTimeoutMs: int
    synthesis: SynthesisMode
    systemPrompt: str
    outputSchema: JsonSchema
    includeText: bool


class AnswerEvent(TypedDict):
    event: str
    data: Any


SerpBingEngine = Literal[
    "bing",
    "bing_news",
    "bing_images",
    "bing_videos",
    "bing_shopping",
    "bing_local",
    "bing_maps",
]

SerpGoogleEngine = Literal[
    "google",
    "google_news",
    "google_images",
    "google_videos",
    "google_shopping",
    "google_local",
]

SerpEngine = Literal[
    "google",
    "bing",
    "google_news",
    "google_images",
    "google_videos",
    "google_shopping",
    "google_local",
    "bing_news",
    "bing_images",
    "bing_videos",
    "bing_shopping",
    "bing_local",
    "bing_maps",
]


class SerpOptions(TypedDict, total=False):
    engine: SerpEngine
    country: str
    gl: str
    language: str
    hl: str
    page: int
    offset: int
    start: int
    maxResults: int
    num: int
    format: Literal["json", "html", "raw"]
    fresh: bool
    extras: bool
    udm: Literal["2", "7", "12", "14", "28"]
    filter: Literal["0"]
    includeOmitted: bool
    keepDoorways: bool
    googleShareMs: int
    fallbackEngine: Literal["bing"]
    shape: Literal["vitna", "serpapi"]
    tbs: str
    timeRange: Literal["hour", "day", "week", "month", "year"]
    type: Literal["web", "news", "images", "videos", "shopping", "local"]
    tbm: Literal["nws", "isch", "vid", "shop", "lcl"]
    uule: str
    location: str
    googleDomain: str
    lr: str
    cr: str
    device: Literal["desktop", "mobile"]
    safe: Literal["active", "off"]
    nfpr: Union[bool, Literal["0", "1", 0, 1]]
    linkResolution: Literal["complete", "fast"]
    zone: str
    data_format: Literal["parsed_light"]
    contents: SerpContentsOptions


class SerpBingOptions(TypedDict, total=False):
    engine: SerpBingEngine
    country: str
    gl: str
    language: str
    hl: str
    page: int
    offset: int
    start: int
    maxResults: int
    num: int
    format: Literal["json", "html", "raw"]
    fresh: bool
    extras: bool
    keepDoorways: bool
    shape: Literal["vitna", "serpapi"]
    timeRange: Literal["hour", "day", "week", "month", "year"]
    type: Literal["web", "news", "images", "videos", "shopping", "local"]
    device: Literal["desktop", "mobile"]
    safe: Literal["active", "off"]
    zone: str
    data_format: Literal["parsed_light"]
    contents: SerpContentsOptions


class SerpUrlOptions(TypedDict, total=False):
    format: Literal["json", "html", "raw"]
    fresh: bool
    extras: bool
    includeOmitted: bool
    keepDoorways: bool
    googleShareMs: int
    fallbackEngine: Literal["bing"]
    shape: Literal["vitna", "serpapi"]
    device: Literal["desktop", "mobile"]
    linkResolution: Literal["complete", "fast"]
    zone: str
    data_format: Literal["parsed_light"]
    contents: SerpContentsOptions


class SerpCollectionOptions(TypedDict, total=False):
    engine: Literal["google"]
    country: str
    language: str
    maxResults: int
    maxPages: int
    timeoutMs: int
    fresh: bool


class SerpBatchPacingOptions(TypedDict, total=False):
    minIntervalMs: int
    offPeak: bool
    offPeakDelayMs: int
    offPeakMultiplier: int
    peakHoursUtc: List[int]


class SerpBatchOptions(TypedDict, total=False):
    engine: SerpEngine
    country: str
    language: str
    type: Literal["web", "news", "images", "videos", "shopping", "local"]
    device: Literal["desktop", "mobile"]
    extras: bool
    fresh: bool
    maxResults: int
    shape: Literal["vitna", "serpapi"]
    safe: Literal["active", "off"]
    timeRange: Literal["hour", "day", "week", "month", "year"]
    fallbackEngine: Literal["bing"]
    concurrency: int
    pacing: SerpBatchPacingOptions
    timeoutMs: int
    webhookUrl: str


class AnswerModel(TypedDict, total=False):
    url: str
    apiKey: str
    answer: str
    plan: str
    maxTokens: int
    timeout: float
    opener: Any


class AnswerPlanOptions(TypedDict, total=False):
    maxQueries: int


class AnswerOptions(TypedDict, total=False):
    model: AnswerModel
    plan: Union[bool, AnswerPlanOptions]
    maxSources: int
    maxCharacters: int
    domains: List[str]
    excludeDomains: List[str]
    maxAgeDays: int


class GroundedAnswer(TypedDict):
    question: str
    answer: Optional[str]
    segments: List[Dict[str, Any]]
    coverage: Dict[str, Any]
    queries: List[str]
    evidence: Dict[str, Any]
    generation: Dict[str, Any]
    meta: Dict[str, Any]


class BrowserConnectionOptions(TypedDict, total=False):
    country: str
    network: Literal["auto", "datacenter", "isp", "residential"]
    session: str
    profileId: str
    profileTtlSeconds: int
    byoProxy: str
    allowAuthPost: bool
    allowedOrigins: List[str]
    persist: bool
    language: str
    timezone: str


class BrowserConnection(TypedDict):
    url: str
    headers: Dict[str, str]


# ---- Vitna Unblocker ----


class UnblockOptions(PageControls, total=False):
    output: Literal["json", "html", "text"]


class UnblockResult(TypedDict):
    url: str
    finalUrl: str
    statusCode: int
    contentType: str
    title: str
    output: Literal["json", "html", "text"]
    content: Union[Dict[str, Any], str]
    meta: Dict[str, Any]

