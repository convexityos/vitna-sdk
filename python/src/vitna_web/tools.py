"""First-party zero-dependency agent tool adapters for Vitna (`vitna_web.tools`).

Exposes Vitna's Search, Web APIs, Unblocker, and keyless signed Witness
intelligence as 14 canonical JSON-Schema tools plus drop-in adapters and
dispatchers for:
  - OpenAI Chat Completions & Agents SDK (`to_openai_tools`, `execute_openai_tool_call`)
  - OpenAI Responses API (`to_openai_responses_tools`, `execute_openai_tool_call`)
  - Anthropic Messages API (`to_anthropic_tools`, `execute_anthropic_tool_use`)
  - Model Context Protocol (`to_mcp_tools`)
  - LangChain (`to_langchain_tools`, `as_langchain_tools`, zero hard dependency)
  - LlamaIndex (`to_llamaindex_tools`, zero hard dependency)
  - CrewAI (`as_crewai_tools`, zero hard dependency)
  - Safe agent-loop dispatcher (`execute_tool_call`)
"""

from __future__ import annotations

from dataclasses import dataclass
import importlib
import json
from typing import Any, Callable, Dict, Iterable, List, Mapping, Optional, Sequence, Tuple, Union

from ._client import (
    DEFAULT_INTELLIGENCE_URL,
    DEFAULT_SEARCH_URL,
    DEFAULT_UNBLOCKER_URL,
    Opener,
    Vitna,
    VitnaError,
    VitnaIntelligence,
    VitnaSearch,
    VitnaSuite,
    VitnaUnblocker,
    create_vitna,
)

SERP_ENGINES: Tuple[str, ...] = (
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
)

VITNA_TOOL_NAMES: Tuple[str, ...] = (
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
)


@dataclass(frozen=True)
class VitnaTool:
    """Canonical agent tool descriptor backed by a Vitna client call."""

    name: str
    description: str
    parameters: Dict[str, Any]
    execute: Callable[[Mapping[str, Any]], Any]


def _expect_mapping(value: Any, label: str) -> Dict[str, Any]:
    if not isinstance(value, Mapping):
        raise TypeError(f"{label} must be a JSON object")
    return {str(k): v for k, v in value.items() if v is not None}


def _require_str(value: Any, name: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise TypeError(f"{name} must be a non-empty string")
    return value.strip()


def _optional_pos_int(value: Any, name: str, maximum: int) -> Optional[int]:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value < 1 or value > maximum:
        raise TypeError(f"{name} must be an integer from 1 to {maximum}")
    return value


def _parse_arguments(raw: Any) -> Dict[str, Any]:
    if raw is None or raw == "":
        return {}
    if isinstance(raw, str):
        if not raw.strip():
            return {}
        try:
            parsed = json.loads(raw)
        except Exception as exc:
            raise TypeError("Tool arguments must be valid JSON.") from exc
        return _expect_mapping(parsed, "Tool arguments")
    return _expect_mapping(raw, "Tool arguments")


def _error_payload(exc: Exception) -> Dict[str, Any]:
    payload: Dict[str, Any] = {
        "code": getattr(exc, "code", None) or "tool_execution_error",
        "message": str(exc),
    }
    status = getattr(exc, "status", None)
    if isinstance(status, int):
        payload["status"] = status
    request_id = getattr(exc, "request_id", None)
    if isinstance(request_id, str) and request_id:
        payload["requestId"] = request_id
    return {"error": payload}


def _split_required(args: Mapping[str, Any], key: str, tool_name: str) -> Tuple[str, Dict[str, Any]]:
    data = _expect_mapping(args, f"{tool_name} arguments")
    value = _require_str(data.pop(key, None), key)
    return value, data


def _build_registry(
    *,
    has_web: bool,
    has_search: bool,
    has_unblocker: bool,
    has_intelligence: bool,
    web_client: Callable[[], Any],
    search_client: Callable[[], Any],
    unblocker_client: Callable[[], Any],
    intelligence_client: Callable[[], Any],
) -> Dict[str, VitnaTool]:
    registry: Dict[str, VitnaTool] = {}

    if has_search:
        def _run_search(args: Mapping[str, Any]) -> Any:
            query, opts = _split_required(args, "query", "vitna_search")
            _optional_pos_int(opts.get("maxResults"), "maxResults", 100)
            return search_client().search(query, opts or None)

        registry["vitna_search"] = VitnaTool(
            name="vitna_search",
            description=(
                "Search Vitna's web and vertical indexes with hybrid/lexical retrieval, optional semantic minScore "
                "abstention, native Bing SERP fusion (webFallback), Exa-compatible category aliases, "
                "point-in-time asOf snapshots, and inline contents/excerpts/livecrawl."
            ),
            parameters={
                "type": "object",
                "additionalProperties": False,
                "required": ["query"],
                "properties": {
                    "query": {"type": "string", "minLength": 1, "maxLength": 1000, "description": "Search query string."},
                    "index": {"type": "string", "description": "Target index: web (default), auto, or any vertical index."},
                    "category": {"type": "string", "description": "Category shorthand such as 'research paper', 'company', 'financial report', 'github', or 'news'."},
                    "retrieval": {"type": "string", "enum": ["lexical", "hybrid", "semantic"]},
                    "maxResults": {"type": "integer", "minimum": 1, "maximum": 100},
                    "minScore": {"type": "number", "exclusiveMinimum": 0, "maximum": 1},
                    "webFallback": {"type": "string", "enum": ["off", "auto", "always"]},
                    "includeText": {"type": "array", "items": {"type": "string"}},
                    "excludeText": {"type": "array", "items": {"type": "string"}},
                    "effort": {"type": "string", "enum": ["turbo", "fast", "balanced", "deep"]},
                    "domains": {"type": "array", "items": {"type": "string"}},
                    "excludeDomains": {"type": "array", "items": {"type": "string"}},
                    "startCrawlDate": {"type": "string"},
                    "endCrawlDate": {"type": "string"},
                    "maxAgeDays": {"type": "integer", "minimum": 1, "maximum": 3650},
                    "asOf": {"type": "string"},
                    "contents": {"type": "object", "additionalProperties": True},
                },
            },
            execute=_run_search,
        )

        def _run_answer(args: Mapping[str, Any]) -> Any:
            query, opts = _split_required(args, "query", "vitna_answer")
            _optional_pos_int(opts.get("maxSources"), "maxSources", 20)
            return search_client().synthesize_answer(query, opts or None)

        registry["vitna_answer"] = VitnaTool(
            name="vitna_answer",
            description=(
                "Generate a citation-grounded answer over Vitna Search with verbatim "
                "verification, optional native Bing webFallback, and strict JSON Schema outputSchema validation."
            ),
            parameters={
                "type": "object",
                "additionalProperties": False,
                "required": ["query"],
                "properties": {
                    "query": {"type": "string", "minLength": 1, "maxLength": 1000},
                    "index": {"type": "string"},
                    "category": {"type": "string"},
                    "minScore": {"type": "number", "exclusiveMinimum": 0, "maximum": 1},
                    "webFallback": {"type": "string", "enum": ["off", "auto", "always"]},
                    "synthesis": {"type": "string", "enum": ["auto", "llm", "extractive"]},
                    "maxSources": {"type": "integer", "minimum": 1, "maximum": 20},
                    "domains": {"type": "array", "items": {"type": "string"}},
                    "excludeDomains": {"type": "array", "items": {"type": "string"}},
                    "startCrawlDate": {"type": "string"},
                    "endCrawlDate": {"type": "string"},
                    "outputSchema": {"type": "object", "additionalProperties": True},
                },
            },
            execute=_run_answer,
        )

        def _run_serp(args: Mapping[str, Any]) -> Any:
            query, opts = _split_required(args, "query", "vitna_serp")
            return search_client().serp(query, opts or None)

        registry["vitna_serp"] = VitnaTool(
            name="vitna_serp",
            description=(
                "Retrieve live structured Google or Bing SERP results across web, news, "
                "images, videos, shopping, and local verticals (including SerpApi vertical "
                "aliases like bing_news, bing_images, google_news, bing_maps)."
            ),
            parameters={
                "type": "object",
                "additionalProperties": False,
                "required": ["query"],
                "properties": {
                    "query": {"type": "string", "minLength": 1, "maxLength": 1000},
                    "engine": {"type": "string", "enum": list(SERP_ENGINES)},
                    "type": {"type": "string", "enum": ["web", "news", "images", "videos", "shopping", "local"]},
                    "timeRange": {"type": "string", "enum": ["hour", "day", "week", "month", "year"]},
                    "country": {"type": "string"},
                    "language": {"type": "string"},
                    "maxResults": {"type": "integer", "minimum": 1, "maximum": 30},
                    "device": {"type": "string", "enum": ["desktop", "mobile"]},
                    "extras": {"type": "boolean"},
                    "shape": {"type": "string", "enum": ["vitna", "serpapi"]},
                },
            },
            execute=_run_serp,
        )

        def _run_similar(args: Mapping[str, Any]) -> Any:
            url, opts = _split_required(args, "url", "vitna_similar")
            return search_client().similar(url, opts or None)

        registry["vitna_similar"] = VitnaTool(
            name="vitna_similar",
            description="Find nearest semantically similar indexed pages for a public HTTPS URL.",
            parameters={
                "type": "object",
                "additionalProperties": False,
                "required": ["url"],
                "properties": {
                    "url": {"type": "string"},
                    "index": {"type": "string"},
                    "maxResults": {"type": "integer", "minimum": 1, "maximum": 100},
                    "minScore": {"type": "number", "exclusiveMinimum": 0, "maximum": 1},
                    "domains": {"type": "array", "items": {"type": "string"}},
                    "excludeDomains": {"type": "array", "items": {"type": "string"}},
                    "startCrawlDate": {"type": "string"},
                    "endCrawlDate": {"type": "string"},
                    "contents": {"type": "object", "additionalProperties": True},
                },
            },
            execute=_run_similar,
        )

        def _run_contents(args: Mapping[str, Any]) -> Any:
            data = _expect_mapping(args, "vitna_contents arguments")
            urls = data.pop("urls", None)
            if not isinstance(urls, list) or not urls:
                raise TypeError("vitna_contents requires a non-empty list 'urls'")
            return search_client().contents(urls, data or None)

        registry["vitna_contents"] = VitnaTool(
            name="vitna_contents",
            description=(
                "Batch-hydrate stored index contents and optional bounded livecrawl for 1 to 20 "
                "public HTTPS URLs (text, highlights, excerpts, summary, extras links/imageLinks, "
                "same-origin subpages, injection guard, token budgets)."
            ),
            parameters={
                "type": "object",
                "additionalProperties": False,
                "required": ["urls"],
                "properties": {
                    "urls": {"type": "array", "minItems": 1, "maxItems": 20, "items": {"type": "string"}},
                    "index": {"type": "string"},
                    "query": {"type": "string"},
                    "text": {"oneOf": [{"type": "boolean"}, {"type": "object", "additionalProperties": True}]},
                    "highlights": {"oneOf": [{"type": "boolean"}, {"type": "object", "additionalProperties": True}]},
                    "excerpts": {"oneOf": [{"type": "boolean"}, {"type": "object", "additionalProperties": True}]},
                    "summary": {"oneOf": [{"type": "boolean"}, {"type": "object", "additionalProperties": True}]},
                    "extras": {"type": "object", "additionalProperties": True},
                    "subpages": {"type": "integer", "minimum": 0, "maximum": 5},
                    "subpageTarget": {"oneOf": [{"type": "string"}, {"type": "array", "items": {"type": "string"}}]},
                    "livecrawl": {"type": "string", "enum": ["never", "fallback", "preferred", "always"]},
                    "livecrawlTimeoutMs": {"type": "integer", "minimum": 500, "maximum": 15000},
                    "maxTotalCharacters": {"type": "integer", "minimum": 100, "maximum": 400000},
                    "maxTotalTokens": {"type": "integer", "minimum": 25, "maximum": 100000},
                    "injection": {"type": "string", "enum": ["scan", "strip"]},
                    "asOf": {"type": "string"},
                },
            },
            execute=_run_contents,
        )

        if not has_web:
            def _run_search_research(args: Mapping[str, Any]) -> Any:
                query, opts = _split_required(args, "query", "vitna_research")
                return search_client().research(query, opts or None)

            registry["vitna_research"] = VitnaTool(
                name="vitna_research",
                description=(
                    "Build a cited source brief over Vitna Search with optional grounded answer "
                    "synthesis and strict JSON Schema outputSchema validation."
                ),
                parameters={
                    "type": "object",
                    "additionalProperties": False,
                    "required": ["query"],
                    "properties": {
                        "query": {"type": "string", "minLength": 1, "maxLength": 1000},
                        "maxSources": {"type": "integer", "minimum": 1, "maximum": 5},
                        "maxCharacters": {"type": "integer", "minimum": 1, "maximum": 16000},
                        "domains": {"type": "array", "items": {"type": "string"}},
                        "excludeDomains": {"type": "array", "items": {"type": "string"}},
                        "maxAgeDays": {"type": "integer", "minimum": 1, "maximum": 3650},
                        "synthesize": {"oneOf": [{"type": "boolean"}, {"type": "string", "enum": ["auto", "llm", "extractive"]}]},
                        "outputSchema": {"type": "object", "additionalProperties": True},
                    },
                },
                execute=_run_search_research,
            )
    elif has_web:
        def _run_web_search(args: Mapping[str, Any]) -> Any:
            query, opts = _split_required(args, "query", "vitna_search")
            return web_client().search(query, opts or None)

        registry["vitna_search"] = VitnaTool(
            name="vitna_search",
            description="Search Vitna's web and vertical indexes through the Web API.",
            parameters={
                "type": "object",
                "additionalProperties": False,
                "required": ["query"],
                "properties": {
                    "query": {"type": "string", "minLength": 1, "maxLength": 1000},
                    "index": {"type": "string"},
                    "maxResults": {"type": "integer", "minimum": 1, "maximum": 20},
                    "minScore": {"type": "number", "exclusiveMinimum": 0, "maximum": 1},
                    "webFallback": {"type": "string", "enum": ["off", "auto", "always"]},
                    "includeText": {"type": "array", "items": {"type": "string"}},
                    "excludeText": {"type": "array", "items": {"type": "string"}},
                    "effort": {"type": "string", "enum": ["turbo", "fast", "balanced", "deep"]},
                    "domains": {"type": "array", "items": {"type": "string"}},
                    "excludeDomains": {"type": "array", "items": {"type": "string"}},
                    "startCrawlDate": {"type": "string"},
                    "endCrawlDate": {"type": "string"},
                    "asOf": {"type": "string"},
                    "contents": {"type": "object", "additionalProperties": True},
                    "scrape": {"oneOf": [{"type": "boolean"}, {"type": "object", "additionalProperties": True}]},
                },
            },
            execute=_run_web_search,
        )

    if has_web:
        def _run_read(args: Mapping[str, Any]) -> Any:
            url, opts = _split_required(args, "url", "vitna_read_page")
            return web_client().read(url, opts or None)

        registry["vitna_read_page"] = VitnaTool(
            name="vitna_read_page",
            description=(
                "Read a public HTTPS web page as clean Markdown or text with adaptive rendering, "
                "optional highlights, page-grounded question answering, injection stripping, and PII redaction."
            ),
            parameters={
                "type": "object",
                "additionalProperties": False,
                "required": ["url"],
                "properties": {
                    "url": {"type": "string"},
                    "format": {"type": "string", "enum": ["markdown", "text", "html"]},
                    "maxCharacters": {"type": "integer", "minimum": 1, "maximum": 100000},
                    "render": {"oneOf": [{"type": "boolean"}, {"type": "string", "enum": ["auto"]}]},
                    "onlyMainContent": {"type": "boolean"},
                    "highlights": {"oneOf": [{"type": "boolean"}, {"type": "object", "additionalProperties": True}]},
                    "question": {"type": "string"},
                    "injection": {"type": "string", "enum": ["scan", "strip"]},
                    "redact": {"oneOf": [{"type": "boolean"}, {"type": "array", "items": {"type": "string"}}]},
                },
            },
            execute=_run_read,
        )

        def _run_scrape(args: Mapping[str, Any]) -> Any:
            url, opts = _split_required(args, "url", "vitna_scrape")
            _optional_pos_int(opts.get("maxCharacters"), "maxCharacters", 500_000)
            payload: Dict[str, Any] = {
                "format": "markdown",
                "render": "auto",
                "injection": "strip",
                **opts,
            }
            return web_client().scrape(url, payload)

        registry["vitna_scrape"] = VitnaTool(
            name="vitna_scrape",
            description=(
                "Fetch and convert a web page or document into clean Markdown or text with optional JS rendering, "
                "prompt-injection stripping (default strip), and PII redaction."
            ),
            parameters={
                "type": "object",
                "additionalProperties": False,
                "required": ["url"],
                "properties": {
                    "url": {"type": "string", "description": "Public http(s) URL to scrape."},
                    "format": {"type": "string", "enum": ["markdown", "text", "html"], "description": "Output format (default markdown)."},
                    "render": {"oneOf": [{"type": "boolean"}, {"type": "string", "enum": ["auto"]}], "description": "JavaScript rendering mode (default auto)."},
                    "maxCharacters": {"type": "integer", "minimum": 1, "maximum": 500000, "description": "Maximum content characters to return."},
                    "injection": {"type": "string", "enum": ["scan", "detect", "strip"], "description": "Prompt-injection scanning/stripping mode (default strip)."},
                },
            },
            execute=_run_scrape,
        )

        registry["vitna_extract"] = VitnaTool(
            name="vitna_extract",
            description="Extract structured fields from public HTTPS pages via selectors, JSON Schema, prompt, or saved recipe.",
            parameters={
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "url": {"type": "string"},
                    "urls": {"type": "array", "items": {"type": "string"}},
                    "selectors": {"type": "object", "additionalProperties": True},
                    "schema": {"type": "object", "additionalProperties": True},
                    "prompt": {"type": "string"},
                    "recipe": {"type": "string"},
                    "maxPages": {"type": "integer", "minimum": 1, "maximum": 20},
                    "render": {"oneOf": [{"type": "boolean"}, {"type": "string", "enum": ["auto"]}]},
                },
            },
            execute=lambda args: web_client().extract(_expect_mapping(args, "vitna_extract arguments")),
        )

        def _run_research(args: Mapping[str, Any]) -> Any:
            query, opts = _split_required(args, "query", "vitna_research")
            _optional_pos_int(opts.get("maxPages"), "maxPages", 50)
            return web_client().research(query, opts or None)

        registry["vitna_research"] = VitnaTool(
            name="vitna_research",
            description="Run bounded multi-page web research across search hits or seed URLs, returning a cited answer or structured JSON.",
            parameters={
                "type": "object",
                "additionalProperties": False,
                "required": ["query"],
                "properties": {
                    "query": {"type": "string", "minLength": 1, "maxLength": 1000},
                    "urls": {"type": "array", "items": {"type": "string"}},
                    "domains": {"type": "array", "items": {"type": "string"}},
                    "followLinks": {"type": "boolean"},
                    "maxSources": {"type": "integer", "minimum": 1, "maximum": 20},
                    "maxPages": {"type": "integer", "minimum": 1, "maximum": 50},
                    "maxRounds": {"type": "integer", "minimum": 1, "maximum": 3},
                    "answer": {"type": "boolean"},
                    "schema": {"type": "object", "additionalProperties": True},
                    "render": {"oneOf": [{"type": "boolean"}, {"type": "string", "enum": ["auto"]}]},
                },
            },
            execute=_run_research,
        )

        def _run_verify(args: Mapping[str, Any]) -> Any:
            claim, opts = _split_required(args, "claim", "vitna_verify_claim")
            return web_client().verify(claim, opts or None)

        registry["vitna_verify_claim"] = VitnaTool(
            name="vitna_verify_claim",
            description="Deterministically verify a factual claim against live pages or search discovery with verbatim evidence offsets and SHA-256 attestation.",
            parameters={
                "type": "object",
                "additionalProperties": False,
                "required": ["claim"],
                "properties": {
                    "claim": {"type": "string", "minLength": 3, "maxLength": 2000},
                    "urls": {"type": "array", "items": {"type": "string"}},
                    "query": {"type": "string"},
                    "maxSources": {"type": "integer", "minimum": 1, "maximum": 10},
                    "minOverlap": {"type": "number", "minimum": 0, "maximum": 1},
                    "render": {"oneOf": [{"type": "boolean"}, {"type": "string", "enum": ["auto"]}]},
                },
            },
            execute=_run_verify,
        )

        def _run_entity(args: Mapping[str, Any]) -> Any:
            domain, opts = _split_required(args, "domain", "vitna_entity_dossier")
            return web_client().entity(domain, opts or None)

        registry["vitna_entity_dossier"] = VitnaTool(
            name="vitna_entity_dossier",
            description="Assemble a live company alt-data dossier across profile, ATS open roles, IR releases, DNS/SaaS infra, SEC filings, and news.",
            parameters={
                "type": "object",
                "additionalProperties": False,
                "required": ["domain"],
                "properties": {
                    "domain": {"type": "string"},
                    "name": {"type": "string"},
                    "ticker": {"type": "string"},
                    "modules": {"type": "array", "items": {"type": "string", "enum": ["profile", "careers", "ir", "infra", "filings", "news"]}},
                    "maxItems": {"type": "integer", "minimum": 1, "maximum": 50},
                },
            },
            execute=_run_entity,
        )

        def _run_parse(args: Mapping[str, Any]) -> Any:
            data = _expect_mapping(args, "vitna_parse_document arguments")
            _require_str(data.get("url"), "url")
            return web_client().parse(data)

        registry["vitna_parse_document"] = VitnaTool(
            name="vitna_parse_document",
            description="Parse a PDF, DOCX, XLSX, or PPTX URL into structured pages, tables, Markdown, and citation offsets with optional OCR.",
            parameters={
                "type": "object",
                "additionalProperties": False,
                "required": ["url"],
                "properties": {
                    "url": {"type": "string"},
                    "kind": {"type": "string", "enum": ["pdf", "docx", "xlsx", "pptx"]},
                    "format": {"type": "string", "enum": ["structured", "markdown", "both"]},
                    "maxPages": {"type": "integer", "minimum": 1, "maximum": 500},
                    "maxCharacters": {"type": "integer", "minimum": 100, "maximum": 1000000},
                    "ocr": {"type": "string", "enum": ["off", "auto", "force"]},
                    "render": {"oneOf": [{"type": "boolean"}, {"type": "string", "enum": ["auto"]}]},
                },
            },
            execute=_run_parse,
        )

    if has_unblocker:
        def _run_unblock(args: Mapping[str, Any]) -> Any:
            url, opts = _split_required(args, "url", "vitna_unblock")
            payload: Dict[str, Any] = {"output": "markdown", **opts}
            return unblocker_client().unblock(url, payload)

        registry["vitna_unblock"] = VitnaTool(
            name="vitna_unblock",
            description="Fetch a protected public HTTPS page through Vitna Unblocker with adaptive anti-bot escalation and challenge telemetry.",
            parameters={
                "type": "object",
                "additionalProperties": False,
                "required": ["url"],
                "properties": {
                    "url": {"type": "string", "description": "Public HTTPS URL to unblock."},
                    "output": {"type": "string", "enum": ["markdown", "text", "html", "json"], "description": "Response content format (default markdown)."},
                    "country": {"type": "string", "description": "Optional two-letter uppercase ISO country code (e.g. US, DE)."},
                    "render": {"type": "boolean", "description": "Whether to execute page JavaScript in a managed browser."},
                },
            },
            execute=_run_unblock,
        )

    if has_intelligence:
        def _run_market_prices(args: Mapping[str, Any]) -> Any:
            data = _expect_mapping(args, "vitna_market_prices arguments")
            component_class = data.get("componentClass")
            if not component_class:
                return intelligence_client().markets()
            return intelligence_client().tape(
                _require_str(component_class, "componentClass"),
                currency=data.get("currency"),
                provider=data.get("provider"),
                model=data.get("model"),
            )

        registry["vitna_market_prices"] = VitnaTool(
            name="vitna_market_prices",
            description="Read verified, signed AI model, GPU compute, and cloud pricing directly from Vitna's keyless public Witness intelligence record.",
            parameters={
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "componentClass": {"type": "string", "description": "Market class to query (e.g. model, compute, embedding, speech, image, search). Omit to list all tracked markets."},
                    "provider": {"type": "string", "description": "Optional provider slug filter (e.g. openai, anthropic, deepseek)."},
                    "model": {"type": "string", "description": "Optional model name filter."},
                    "currency": {"type": "string", "description": "Optional ISO currency code (e.g. USD, EUR)."},
                },
            },
            execute=_run_market_prices,
        )

    return registry


def create_vitna_tools(
    *,
    api_key: Optional[str] = None,
    web: Optional[Any] = None,
    search: Optional[Any] = None,
    unblocker: Optional[Any] = None,
    intelligence: Optional[Any] = None,
    tools: Optional[Sequence[str]] = None,
    include: Optional[Iterable[str]] = None,
    base_url: Optional[str] = None,
    web_base_url: Optional[str] = None,
    search_base_url: Optional[str] = None,
    unblocker_base_url: Optional[str] = None,
    intelligence_base_url: Optional[str] = None,
    max_retries: Optional[int] = None,
    timeout: Optional[float] = None,
    opener: Optional[Opener] = None,
) -> List[VitnaTool]:
    """Create canonical Vitna agent tools backed by explicit clients and/or a lazy unified suite."""
    if tools is not None and include is not None:
        raise TypeError("create_vitna_tools accepts either tools or include, not both")

    requested_list: Optional[List[str]] = None
    if tools is not None:
        if not isinstance(tools, Sequence) or isinstance(tools, (str, bytes)) or len(tools) == 0:
            raise TypeError("tools must be a non-empty sequence of Vitna tool names")
        requested_list = list(tools)
    elif include is not None:
        if isinstance(include, (str, bytes)):
            raise TypeError("include must be a non-empty iterable of Vitna tool names")
        requested_list = list(include)
        if len(requested_list) == 0:
            raise TypeError("include must be a non-empty iterable of Vitna tool names")

    if requested_list is not None:
        for name in requested_list:
            if not isinstance(name, str) or name not in VITNA_TOOL_NAMES:
                raise TypeError(f"unknown Vitna tool {name!r}; supported: {', '.join(VITNA_TOOL_NAMES)}")

    has_explicit_clients = any(client is not None for client in (web, search, unblocker, intelligence))
    has_suite_options = any(
        value is not None
        for value in (
            api_key,
            base_url,
            web_base_url,
            search_base_url,
            unblocker_base_url,
            intelligence_base_url,
            max_retries,
            timeout,
            opener,
        )
    )
    use_suite = (not has_explicit_clients) or has_suite_options

    suite_holder: List[VitnaSuite] = []

    def get_suite() -> VitnaSuite:
        if not suite_holder:
            suite_holder.append(
                create_vitna(
                    api_key=api_key,
                    base_url=base_url,
                    web_base_url=web_base_url,
                    search_base_url=search_base_url or DEFAULT_SEARCH_URL,
                    unblocker_base_url=unblocker_base_url or DEFAULT_UNBLOCKER_URL,
                    intelligence_base_url=intelligence_base_url or DEFAULT_INTELLIGENCE_URL,
                    max_retries=2 if max_retries is None else max_retries,
                    timeout=timeout,
                    opener=opener,
                )
            )
        return suite_holder[0]

    available = _build_registry(
        has_web=(web is not None) or use_suite,
        has_search=(search is not None) or use_suite,
        has_unblocker=(unblocker is not None) or use_suite,
        has_intelligence=(intelligence is not None) or use_suite,
        web_client=lambda: web if web is not None else get_suite().web,
        search_client=lambda: search if search is not None else get_suite().search,
        unblocker_client=lambda: unblocker if unblocker is not None else get_suite().unblocker,
        intelligence_client=lambda: intelligence if intelligence is not None else get_suite().intelligence,
    )

    if requested_list is None:
        return [available[name] for name in VITNA_TOOL_NAMES if name in available]

    selected: List[VitnaTool] = []
    seen: set[str] = set()
    for name in requested_list:
        if name not in available:
            raise TypeError(
                f"tool {name!r} requires the matching Vitna, VitnaSearch, VitnaUnblocker, or VitnaIntelligence client"
            )
        if name not in seen:
            seen.add(name)
            selected.append(available[name])
    return selected


def to_openai_tools(tools: Sequence[VitnaTool]) -> List[Dict[str, Any]]:
    """Convert Vitna tools to OpenAI Chat Completions / Agents SDK ``tools`` format."""
    return [
        {
            "type": "function",
            "function": {
                "name": tool.name,
                "description": tool.description,
                "parameters": tool.parameters,
            },
        }
        for tool in tools
    ]


def to_openai_responses_tools(tools: Sequence[VitnaTool]) -> List[Dict[str, Any]]:
    """Convert Vitna tools to OpenAI Responses API ``tools`` format."""
    return [
        {
            "type": "function",
            "name": tool.name,
            "description": tool.description,
            "parameters": tool.parameters,
        }
        for tool in tools
    ]


def to_anthropic_tools(tools: Sequence[VitnaTool]) -> List[Dict[str, Any]]:
    """Convert Vitna tools to Anthropic Messages API ``tools`` format."""
    return [
        {
            "name": tool.name,
            "description": tool.description,
            "input_schema": tool.parameters,
        }
        for tool in tools
    ]


def to_mcp_tools(tools: Sequence[VitnaTool]) -> List[Dict[str, Any]]:
    """Convert Vitna tools into MCP ``tools/list`` tool definitions."""
    return [
        {
            "name": tool.name,
            "description": tool.description,
            "inputSchema": tool.parameters,
        }
        for tool in tools
    ]


def _invoke_tool_raw(
    tools: Sequence[VitnaTool],
    name: str,
    arguments: Union[str, Mapping[str, Any], None],
) -> Any:
    for tool in tools:
        if tool.name == name:
            return tool.execute(_parse_arguments(arguments))
    raise TypeError(f"unknown tool: {name!r}")


def execute_tool_call(
    tools: Sequence[VitnaTool],
    name: str,
    args: Optional[Union[Mapping[str, Any], str]] = None,
) -> Dict[str, Any]:
    """Safely execute a named tool call from an LLM response (object or JSON string)
    and return a structured ``{ok, name, data | error}`` envelope."""
    tool = next((entry for entry in tools if entry.name == name), None)
    if tool is None:
        return {
            "ok": False,
            "name": str(name or ""),
            "error": {"code": "unknown_tool", "message": f"Unknown Vitna tool: {name!r}."},
        }

    try:
        parsed = _parse_arguments(args)
    except TypeError as exc:
        return {
            "ok": False,
            "name": tool.name,
            "error": {"code": "invalid_arguments", "message": str(exc)},
        }

    try:
        data = tool.execute(parsed)
        return {"ok": True, "name": tool.name, "data": data}
    except VitnaError as exc:
        err: Dict[str, Any] = {"code": exc.code, "message": exc.message}
        if exc.status is not None:
            err["status"] = exc.status
        if exc.request_id:
            err["requestId"] = exc.request_id
        return {"ok": False, "name": tool.name, "error": err}
    except TypeError as exc:
        return {
            "ok": False,
            "name": tool.name,
            "error": {"code": "invalid_arguments", "message": str(exc)},
        }
    except Exception as exc:  # noqa: BLE001
        return {
            "ok": False,
            "name": tool.name,
            "error": {"code": "tool_execution_failed", "message": str(exc)},
        }


def execute_openai_tool_call(
    tools: Sequence[VitnaTool],
    tool_call: Any,
) -> Dict[str, Any]:
    """Execute an OpenAI Chat Completions or Responses API tool call safely."""
    if isinstance(tool_call, Mapping):
        call_id = tool_call.get("call_id")
        fn = tool_call.get("function")
        is_responses = isinstance(call_id, str) and fn is None
        name = tool_call.get("name") if is_responses else (fn.get("name") if isinstance(fn, Mapping) else None)
        raw_args = tool_call.get("arguments") if is_responses else (fn.get("arguments") if isinstance(fn, Mapping) else None)
        tc_id = tool_call.get("id")
    else:
        call_id = getattr(tool_call, "call_id", None)
        fn = getattr(tool_call, "function", None)
        is_responses = isinstance(call_id, str) and fn is None
        name = getattr(tool_call, "name", None) if is_responses else getattr(fn, "name", None)
        raw_args = getattr(tool_call, "arguments", None) if is_responses else getattr(fn, "arguments", None)
        tc_id = getattr(tool_call, "id", None)

    try:
        payload = _invoke_tool_raw(tools, str(name or ""), raw_args)
    except Exception as exc:
        payload = _error_payload(exc)

    serialized = json.dumps(payload, ensure_ascii=False)
    if is_responses:
        return {"type": "function_call_output", "call_id": call_id, "output": serialized}
    return {"role": "tool", "tool_call_id": tc_id, "name": name, "content": serialized}


def execute_anthropic_tool_use(
    tools: Sequence[VitnaTool],
    tool_use: Any,
) -> Dict[str, Any]:
    """Execute an Anthropic Messages API ``tool_use`` block and return a ``tool_result``."""
    if isinstance(tool_use, Mapping):
        use_id = tool_use.get("id")
        name = tool_use.get("name")
        raw_input = tool_use.get("input")
    else:
        use_id = getattr(tool_use, "id", None)
        name = getattr(tool_use, "name", None)
        raw_input = getattr(tool_use, "input", None)

    try:
        payload = _invoke_tool_raw(tools, str(name or ""), raw_input)
        return {
            "type": "tool_result",
            "tool_use_id": use_id,
            "content": json.dumps(payload, ensure_ascii=False),
        }
    except Exception as exc:
        return {
            "type": "tool_result",
            "tool_use_id": use_id,
            "is_error": True,
            "content": json.dumps(_error_payload(exc), ensure_ascii=False),
        }


def to_langchain_tools(
    tools: Sequence[VitnaTool],
    *,
    structured_tool_cls: Any = None,
) -> List[Any]:
    """Wrap Vitna tools as ``langchain_core.tools.StructuredTool`` instances with ``args_schema``.

    Requires ``langchain-core`` to be installed unless ``structured_tool_cls`` is supplied.
    """
    cls = structured_tool_cls
    if cls is None:
        try:
            cls = importlib.import_module("langchain_core.tools").StructuredTool
        except Exception as exc:
            raise ImportError(
                "to_langchain_tools requires langchain-core: pip install langchain-core"
            ) from exc

    wrapped: List[Any] = []
    for tool in tools:
        def _make_runner(t: VitnaTool) -> Callable[..., str]:
            def _run(**kwargs: Any) -> str:
                return json.dumps(t.execute(kwargs), ensure_ascii=False)
            _run.__name__ = t.name
            _run.__doc__ = t.description
            return _run

        wrapped.append(
            cls.from_function(
                func=_make_runner(tool),
                name=tool.name,
                description=tool.description,
                args_schema=tool.parameters,
            )
        )
    return wrapped


def as_langchain_tools(
    tools: Sequence[VitnaTool],
    *,
    structured_tool_cls: Any = None,
) -> List[Any]:
    """Wrap Vitna tools as LangChain ``StructuredTool`` objects without requiring
    ``langchain-core`` as a hard dependency."""
    cls = structured_tool_cls
    if cls is None:
        try:
            cls = importlib.import_module("langchain_core.tools").StructuredTool
        except Exception as exc:
            raise ImportError(
                "langchain-core is required for as_langchain_tools(). Install it with `pip install langchain-core`."
            ) from exc

    wrapped: List[Any] = []
    for tool in tools:
        def _make_fn(t: VitnaTool) -> Callable[..., str]:
            def _fn(**kwargs: Any) -> str:
                return json.dumps(t.execute(kwargs), ensure_ascii=False)
            _fn.__name__ = t.name
            _fn.__doc__ = t.description
            return _fn

        wrapped.append(
            cls.from_function(
                func=_make_fn(tool),
                name=tool.name,
                description=tool.description,
            )
        )
    return wrapped


def to_llamaindex_tools(
    tools: Sequence[VitnaTool],
    *,
    function_tool_cls: Any = None,
) -> List[Any]:
    """Wrap Vitna tools as ``llama_index.core.tools.FunctionTool`` instances.

    Requires ``llama-index-core`` to be installed unless ``function_tool_cls`` is supplied.
    """
    cls = function_tool_cls
    if cls is None:
        try:
            cls = importlib.import_module("llama_index.core.tools").FunctionTool
        except Exception as exc:
            raise ImportError(
                "to_llamaindex_tools requires llama-index-core: pip install llama-index-core"
            ) from exc

    wrapped: List[Any] = []
    for tool in tools:
        def _make_runner(t: VitnaTool) -> Callable[..., str]:
            def _run(**kwargs: Any) -> str:
                return json.dumps(t.execute(kwargs), ensure_ascii=False)
            _run.__name__ = t.name
            _run.__doc__ = t.description
            return _run

        wrapped.append(
            cls.from_defaults(
                fn=_make_runner(tool),
                name=tool.name,
                description=tool.description,
            )
        )
    return wrapped


def as_crewai_tools(
    tools: Sequence[VitnaTool],
    *,
    base_tool_cls: Any = None,
) -> List[Any]:
    """Wrap Vitna tools as CrewAI ``BaseTool`` instances without requiring ``crewai``
    as a hard dependency."""
    cls = base_tool_cls
    if cls is None:
        try:
            cls = importlib.import_module("crewai.tools").BaseTool
        except Exception as exc:
            raise ImportError(
                "crewai is required for as_crewai_tools(). Install it with `pip install crewai`."
            ) from exc

    wrapped: List[Any] = []
    for tool in tools:
        def _make_run(t: VitnaTool) -> Callable[..., str]:
            def _run(self: Any, **kwargs: Any) -> str:
                return json.dumps(t.execute(kwargs), ensure_ascii=False)
            return _run

        tool_cls = type(
            f"VitnaCrewTool_{tool.name}",
            (cls,),
            {
                "name": tool.name,
                "description": tool.description,
                "_run": _make_run(tool),
            },
        )
        wrapped.append(tool_cls())
    return wrapped
