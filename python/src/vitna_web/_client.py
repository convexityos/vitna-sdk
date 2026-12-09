"""The Vitna Web API from Python: a method for every route.

Standard library only. What it adds over urllib: the key on every request,
an error that carries the API's own code (and the step a browser action
failed at), retries where a retry cannot repeat work, waiting on background
jobs, and research's event stream as an iterator.
"""

from __future__ import annotations

import email.utils
import json
import math
import os
import re
import socket
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from typing import Any, Callable, Dict, Iterator, List, Mapping, Optional, Sequence, Union

from . import types as t
from .answer import MAX_PLANNED_QUERIES, answer_messages, merge_evidence, parse_plan, plan_messages
from .grounding import GroundingError, INSUFFICIENT_EVIDENCE, verify_answer

DEFAULT_BASE_URL = "https://web.vitna.ai"
DEFAULT_SEARCH_URL = "https://search.vitna.ai"
DEFAULT_UNBLOCKER_URL = "https://unblock.vitna.ai"
DEFAULT_INTELLIGENCE_URL = "https://vitna.ai"
_TERMINAL = frozenset({"completed", "failed", "cancelled"})
_SERP_TERMINAL = frozenset({"completed", "partial", "failed", "cancelled", "interrupted"})
# Opens a request with a timeout in seconds; urllib's by default. Tests pass their own.
Opener = Callable[[urllib.request.Request, float], Any]


class VitnaError(Exception):
    """A failed request: the API's code and message, with its request id when it sent one."""

    def __init__(
        self,
        message: str,
        *,
        status: Optional[int] = None,
        code: str = "request_failed",
        request_id: Optional[str] = None,
        retry_after: Optional[float] = None,
        action: Optional[Dict[str, Any]] = None,
        upstream_status_code: Optional[int] = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        #: The HTTP status, or None when no response arrived.
        self.status = status
        #: The API's error code, or network_error, client_timeout or job_wait_timeout.
        self.code = code
        self.request_id = request_id
        #: Seconds, from a 429's Retry-After.
        self.retry_after = retry_after
        #: For a failed browser action, the step it stopped at: {"index": 2, "type": "click"}.
        self.action = action
        #: On Vitna Unblocker, the upstream HTTP status observed when a challenge or action failed.
        self.upstream_status_code = upstream_status_code

    def __repr__(self) -> str:
        return f"VitnaError(code={self.code!r}, status={self.status!r}, message={self.message!r})"


def _snake(name: str) -> str:
    return re.sub(r"(?<!^)(?=[A-Z])", "_", name).lower()


def _fields(kind: Any) -> frozenset:
    return frozenset(kind.__required_keys__ | kind.__optional_keys__)


def _body(kind: Any, options: Optional[Mapping[str, Any]], keywords: Mapping[str, Any], fixed: Optional[Mapping[str, Any]] = None) -> Dict[str, Any]:
    """A request body from an options dictionary (API names) and keywords (snake case)."""
    allowed = _fields(kind)
    by_keyword = {_snake(name): name for name in allowed}
    body: Dict[str, Any] = {}
    unknown = sorted(set(options or {}) - allowed)
    if unknown:
        raise TypeError(f"{kind.__name__} does not accept {', '.join(unknown)}; it accepts {', '.join(sorted(allowed))}")
    body.update(options or {})
    for keyword, value in keywords.items():
        name = by_keyword.get(keyword)
        if name is None:
            raise TypeError(f"unexpected keyword {keyword!r}; {kind.__name__} accepts {', '.join(sorted(by_keyword))}")
        body[name] = value
    body.update(fixed or {})
    return body


def _segment(value: str, name: str) -> str:
    # One path segment. Quoting keeps a slash inside it, and a dot segment is
    # refused, since "/v1/jobs/.." would resolve to a different route.
    if not isinstance(value, str) or value in ("", ".", ".."):
        raise ValueError(f"{name} must be a non-empty string other than . or ..")
    return urllib.parse.quote(value, safe="")


def _query_value(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (list, tuple)):
        return ",".join(str(item) for item in value)
    return str(value)


def _events(response: Any) -> Iterator[t.ResearchEvent]:
    """Server-sent events: one {"event", "data"} per frame, data parsed as JSON."""
    with response:
        event, data = "message", []
        for raw in response:
            line = raw.decode("utf-8").rstrip("\r\n")
            if not line:
                if data:
                    yield {"event": event, "data": json.loads("\n".join(data))}
                event, data = "message", []
            elif line.startswith("event:"):
                event = line[6:].strip()
            elif line.startswith("data:"):
                value = line[5:]
                data.append(value[1:] if value.startswith(" ") else value)


def _parse_retry_after(raw: Optional[str]) -> Optional[float]:
    if not isinstance(raw, str):
        return None
    trimmed = raw.strip()
    if not trimmed:
        return None
    try:
        seconds = float(trimmed)
        if math.isfinite(seconds) and seconds >= 0:
            return seconds
    except ValueError:
        pass
    try:
        parsed = email.utils.parsedate_to_datetime(trimmed)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        delta = (parsed - datetime.now(timezone.utc)).total_seconds()
        return float(max(0, math.ceil(delta)))
    except (TypeError, ValueError, OverflowError):
        return None


def _is_loopback_base_url(base_url: str) -> bool:
    try:
        host = (urllib.parse.urlsplit(base_url).hostname or "").lower()
        return host in ("localhost", "127.0.0.1", "::1")
    except ValueError:
        return False


_BYOK_PROVIDERS = frozenset({"openai", "openrouter", "together", "groq", "fireworks", "deepseek", "xai"})


def _byok_headers(llm: Optional[Mapping[str, Any]]) -> Dict[str, str]:
    if llm is None:
        return {}
    if not isinstance(llm, Mapping):
        raise TypeError("llm must be a mapping with model, api_key/apiKey, and provider or url")
    model = llm.get("model")
    api_key = llm.get("apiKey") if llm.get("apiKey") is not None else llm.get("api_key")
    provider = llm.get("provider")
    url = llm.get("url")
    if not isinstance(model, str) or not model.strip() or len(model) > 128 or _has_control(model):
        raise TypeError("llm.model must be a non-empty string of at most 128 characters")
    if not isinstance(api_key, str) or not api_key.strip() or _has_control(api_key):
        raise TypeError("llm.api_key must be a non-empty string without control characters")
    headers: Dict[str, str] = {"x-vitna-llm-model": model.strip(), "x-vitna-llm-key": api_key.strip()}
    if provider is not None and url is not None:
        raise TypeError("provide llm.provider or llm.url, not both")
    if provider is not None:
        if not isinstance(provider, str) or provider.strip().lower() not in _BYOK_PROVIDERS:
            raise TypeError(f"llm.provider must be one of {', '.join(sorted(_BYOK_PROVIDERS))}")
        headers["x-vitna-llm-provider"] = provider.strip().lower()
    elif url is not None:
        parsed = urllib.parse.urlsplit(url) if isinstance(url, str) else None
        if parsed is None or parsed.scheme not in ("https", "http") or not parsed.netloc or "@" in parsed.netloc:
            raise TypeError("llm.url must be a valid http(s) URL without credentials")
        headers["x-vitna-llm-url"] = url.strip()
    else:
        raise TypeError("llm requires either provider or url")
    return headers


class _Transport:
    def __init__(self, token: Optional[str], base_url: str, max_retries: int, timeout: float, opener: Optional[Opener], key_hint: str = "VITNA_WEB_KEY") -> None:
        # token None sends no credential, for the one route that takes none.
        if token is not None and (not isinstance(token, str) or not token):
            raise ValueError(f"an API key is required: pass api_key or set {key_hint}")
        parsed = urllib.parse.urlsplit(base_url)
        if parsed.scheme not in ("https", "http") or not parsed.netloc or "@" in parsed.netloc or parsed.query or parsed.fragment:
            raise ValueError("base_url must be an http(s) origin, optionally with a path")
        if not isinstance(max_retries, int) or isinstance(max_retries, bool) or not 0 <= max_retries <= 10:
            raise ValueError("max_retries must be an integer from 0 to 10")
        if not timeout or timeout <= 0:
            raise ValueError("timeout must be a positive number of seconds")
        self._token, self._base = token, base_url.rstrip("/")
        self._max_retries, self._timeout = max_retries, timeout
        self._open = opener or (lambda request, seconds: urllib.request.urlopen(request, timeout=seconds))

    def send(self, method: str, path: str, *, body: Any = None, query: Optional[Mapping[str, Any]] = None, timeout: Optional[float] = None, stream: bool = False, raw: bool = False, accept_html: bool = False, llm: Optional[Mapping[str, Any]] = None) -> Any:
        """One API call. A 429 is retried after its Retry-After, since the API
        refused it before doing any work; a GET or DELETE is also retried after
        a network failure or a 502, 503 or 504. A POST is never retried
        otherwise, because it may already have read (and counted) pages."""
        url = f"{self._base}{path}"
        pairs = [(name, _query_value(value)) for name, value in (query or {}).items() if value is not None]
        if pairs:
            url = f"{url}?{urllib.parse.urlencode(pairs)}"
        idempotent = method in ("GET", "DELETE")
        headers = {"accept": "text/event-stream" if stream else "application/json, text/html;q=0.9" if accept_html else "application/json"}
        if self._token is not None:
            headers["authorization"] = f"Bearer {self._token}"
        headers.update(_byok_headers(llm))
        data = None
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["content-type"] = "application/json"
        seconds = timeout or self._timeout
        attempt = 0
        while True:
            request = urllib.request.Request(url, data=data, method=method, headers=headers)
            try:
                response = self._open(request, seconds)
            except urllib.error.HTTPError as error:
                failure = self._failure(error)
                retryable = error.code == 429 or (idempotent and error.code in (502, 503, 504))
                if retryable and attempt < self._max_retries:
                    time.sleep(min(failure.retry_after, 120) if failure.retry_after is not None else 2 ** attempt)
                    attempt += 1
                    continue
                raise failure from None
            except (urllib.error.URLError, OSError) as error:
                reason = getattr(error, "reason", error)
                timed_out = isinstance(reason, (socket.timeout, TimeoutError))
                if idempotent and not timed_out and attempt < self._max_retries:
                    time.sleep(0.5 * 2 ** attempt)
                    attempt += 1
                    continue
                code = "client_timeout" if timed_out else "network_error"
                message = f"The request did not finish within {seconds} seconds." if timed_out else "The request could not reach the API."
                raise VitnaError(message, code=code) from error
            if stream:
                return response
            content_type = ""
            if hasattr(response, "headers") and response.headers is not None:
                content_type = response.headers.get("content-type", "") or ""
            try:
                with response:
                    payload = response.read()
            except OSError as error:
                timed_out = isinstance(error, (socket.timeout, TimeoutError))
                raise VitnaError("The response did not arrive in full.", code="client_timeout" if timed_out else "network_error") from error
            if raw or (accept_html and content_type.lower().startswith("text/html")):
                return payload.decode("utf-8")
            if not payload:
                return {}
            try:
                return json.loads(payload)
            except ValueError as error:
                status = getattr(response, "status", None)
                req_id = response.headers.get("x-request-id") if hasattr(response, "headers") and response.headers is not None else None
                raise VitnaError(
                    f"The API returned invalid JSON (HTTP {status})." if status is not None else "The API returned invalid JSON.",
                    status=status if isinstance(status, int) else None,
                    code="invalid_response",
                    request_id=req_id,
                ) from error

    def ws_connection(
        self,
        path: str,
        *,
        query: Optional[Mapping[str, Any]] = None,
        extra_headers: Optional[Mapping[str, Any]] = None,
    ) -> t.BrowserConnection:
        parsed = urllib.parse.urlsplit(f"{self._base}{path}")
        scheme = "wss" if parsed.scheme == "https" else "ws"
        pairs = [(name, _query_value(value)) for name, value in (query or {}).items() if value is not None]
        qs = urllib.parse.urlencode(pairs)
        url = urllib.parse.urlunsplit((scheme, parsed.netloc, parsed.path, qs, ""))
        headers: Dict[str, str] = {} if self._token is None else {"authorization": f"Bearer {self._token}"}
        for name, value in (extra_headers or {}).items():
            if value is not None:
                headers[name] = str(value)
        return {"url": url, "headers": headers}

    @staticmethod
    def _failure(error: urllib.error.HTTPError) -> VitnaError:
        try:
            parsed = json.loads(error.read() or b"{}")
        except (ValueError, OSError):
            parsed = {}
        finally:
            error.close()
        failure = parsed.get("error") if isinstance(parsed, dict) else None
        failure = failure if isinstance(failure, dict) else {}
        meta = parsed.get("meta") if isinstance(parsed, dict) and isinstance(parsed.get("meta"), dict) else {}
        retry_after = _parse_retry_after(error.headers.get("retry-after") if error.headers else None)
        raw_upstream = failure.get("statusCode")
        if not (isinstance(raw_upstream, int) and not isinstance(raw_upstream, bool)):
            raw_upstream = failure.get("targetStatus")
        upstream = raw_upstream if isinstance(raw_upstream, int) and not isinstance(raw_upstream, bool) else None
        return VitnaError(
            failure["message"] if isinstance(failure.get("message"), str) else f"The API answered HTTP {error.code}.",
            status=error.code,
            code=failure["code"] if isinstance(failure.get("code"), str) else "http_error",
            request_id=meta.get("requestId") or (error.headers.get("x-request-id") if error.headers else None),
            retry_after=retry_after,
            action=failure.get("action") if isinstance(failure.get("action"), dict) else None,
            upstream_status_code=upstream,
        )


class _Resource:
    def __init__(self, http: _Transport) -> None:
        self._http = http


class Monitors(_Resource):
    def create(self, options: Optional[t.MonitorOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> Dict[str, Any]:
        return self._http.send("POST", "/v1/monitors", body=_body(t.MonitorOptions, options, keywords), timeout=request_timeout)

    def list(self, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/v1/monitors", timeout=request_timeout)

    def get(self, id: str, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", f"/v1/monitors/{_segment(id, 'id')}", timeout=request_timeout)

    def delete(self, id: str, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("DELETE", f"/v1/monitors/{_segment(id, 'id')}", timeout=request_timeout)

    def check(self, id: str, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("POST", f"/v1/monitors/{_segment(id, 'id')}/check", timeout=request_timeout)


class Recipes(_Resource):
    def draft(self, options: Mapping[str, Any], *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("POST", "/v1/recipes/draft", body=dict(options), timeout=request_timeout)

    def create(self, options: Mapping[str, Any], *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("POST", "/v1/recipes", body=dict(options), timeout=request_timeout)

    def list(self, *, scope: Optional[str] = None, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/v1/recipes", query={"scope": scope}, timeout=request_timeout)

    def get(self, id: str, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", f"/v1/recipes/{_segment(id, 'id')}", timeout=request_timeout)

    def delete(self, id: str, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("DELETE", f"/v1/recipes/{_segment(id, 'id')}", timeout=request_timeout)


class BrowserProfiles(_Resource):
    def get(self, id: str, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", f"/v1/browser/profiles/{_segment(id, 'id')}", timeout=request_timeout)

    def delete(self, id: str, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("DELETE", f"/v1/browser/profiles/{_segment(id, 'id')}", timeout=request_timeout)


class Datasets(_Resource):
    def create(self, definition: Mapping[str, Any], *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("POST", "/v1/datasets", body=dict(definition), timeout=request_timeout)

    def list(self, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/v1/datasets", timeout=request_timeout)

    def get(self, id: str, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", f"/v1/datasets/{_segment(id, 'id')}", timeout=request_timeout)

    def delete(self, id: str, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("DELETE", f"/v1/datasets/{_segment(id, 'id')}", timeout=request_timeout)

    def run(self, id: str, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("POST", f"/v1/datasets/{_segment(id, 'id')}/run", timeout=request_timeout)

    def records(self, id: str, *, run: Any = None, format: Optional[str] = None, request_timeout: Optional[float] = None) -> str:
        """The records file's text, JSON Lines unless format is "csv"."""
        return self._http.send("GET", f"/v1/datasets/{_segment(id, 'id')}/records", query={"run": run, "format": format}, timeout=request_timeout, raw=True)

    def changes(self, id: str, *, after: Optional[int] = None, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", f"/v1/datasets/{_segment(id, 'id')}/changes", query={"after": after}, timeout=request_timeout)


class Published(_Resource):
    def list(self, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/v1/published", timeout=request_timeout)

    def get(self, slug: str, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", f"/v1/published/{_segment(slug, 'slug')}", timeout=request_timeout)

    def records(self, slug: str, *, run: Any = None, format: Optional[str] = None, request_timeout: Optional[float] = None) -> str:
        return self._http.send("GET", f"/v1/published/{_segment(slug, 'slug')}/records", query={"run": run, "format": format}, timeout=request_timeout, raw=True)

    def changes(self, slug: str, *, after: Optional[int] = None, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", f"/v1/published/{_segment(slug, 'slug')}/changes", query={"after": after}, timeout=request_timeout)


class Sources(_Resource):
    def list(self, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/v1/sources", timeout=request_timeout)

    def get(self, provider: str, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", f"/v1/sources/{_segment(provider, 'provider')}", timeout=request_timeout)

    def find(self, options: Mapping[str, Any], *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("POST", "/v1/sources/find", body=dict(options), timeout=request_timeout)

    def run(self, options: Mapping[str, Any], *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("POST", "/v1/sources/run", body=dict(options), timeout=request_timeout)


class Firehose(_Resource):
    def read(self, *, after: Optional[int] = None, limit: Optional[int] = None, domain: Any = None, language: Any = None, text: Optional[bool] = None, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/v1/firehose", query={"after": after, "limit": limit, "domain": domain, "language": language, "text": text}, timeout=request_timeout)

    def events(self, *, topic: Any = None, since: Optional[str] = None, limit: Optional[int] = None, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/v1/firehose/events", query={"topic": topic, "since": since, "limit": limit}, timeout=request_timeout)

    def backfill(self, options: Mapping[str, Any], *, request_timeout: Optional[float] = None) -> t.TaskJob:
        return self._http.send("POST", "/v1/firehose/backfill", body=dict(options), timeout=request_timeout)


class Vitna:
    """A client for one API key.

    Every route's options can be passed as a dictionary with the API's own
    names, as keywords in snake case, or both::

        vitna.scrape("https://example.com/", {"maxCharacters": 5000}, wait_for="main")
    """

    def __init__(self, api_key: Optional[str] = None, *, base_url: str = DEFAULT_BASE_URL, max_retries: int = 2, timeout: float = 120.0, opener: Optional[Opener] = None) -> None:
        resolved = api_key if api_key is not None else (os.environ.get("VITNA_WEB_KEY") or os.environ.get("VITNA_KEY"))
        if resolved is None and not _is_loopback_base_url(base_url):
            raise ValueError("an API key is required: pass api_key or set VITNA_WEB_KEY or VITNA_KEY")
        self._http = _Transport(resolved, base_url, max_retries, timeout, opener, key_hint="VITNA_WEB_KEY or VITNA_KEY")
        self.monitors = Monitors(self._http)
        self.recipes = Recipes(self._http)
        self.browser_profiles = BrowserProfiles(self._http)
        self.datasets = Datasets(self._http)
        self.published = Published(self._http)
        self.sources = Sources(self._http)
        self.firehose = Firehose(self._http)

    def _post(self, path: str, kind: Any, options: Any, keywords: Mapping[str, Any], fixed: Mapping[str, Any], request_timeout: Optional[float], stream: bool = False, llm: Optional[Mapping[str, Any]] = None) -> Any:
        return self._http.send("POST", path, body=_body(kind, options, keywords, fixed), timeout=request_timeout, stream=stream, llm=llm)

    def request(self, method: str, path: str, *, body: Any = None, query: Optional[Mapping[str, Any]] = None, request_timeout: Optional[float] = None, llm: Optional[t.ByokLlmConfig] = None) -> Any:
        """Any route under /v1/, for one this client does not name yet."""
        if not isinstance(path, str) or not path.startswith("/v1/"):
            raise ValueError("path must start with /v1/")
        return self._http.send(method, path, body=body, query=query, timeout=request_timeout, llm=llm)

    def scrape(self, url: str, options: Optional[t.ScrapeOptions] = None, *, llm: Optional[t.ByokLlmConfig] = None, request_timeout: Optional[float] = None, **keywords: Any) -> t.ScrapeResult:
        return self._post("/v1/scrape", t.ScrapeOptions, options, keywords, {"url": url}, request_timeout, llm=llm)

    def read(self, url: str, options: Optional[t.ScrapeOptions] = None, *, llm: Optional[t.ByokLlmConfig] = None, request_timeout: Optional[float] = None, **keywords: Any) -> t.ScrapeResult:
        """The same route as scrape, under its other name."""
        return self._post("/v1/read", t.ScrapeOptions, options, keywords, {"url": url}, request_timeout, llm=llm)

    def batch_scrape(self, urls: Any, options: Optional[t.BatchScrapeOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> t.BatchScrapeResult:
        """Scrape up to 20 URLs in one request."""
        return self._post("/v1/batch", t.BatchScrapeOptions, options, keywords, {"urls": list(urls), "async": False}, request_timeout)

    def start_batch_scrape(self, urls: Any, options: Optional[t.StartBatchScrapeOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> t.TaskJob:
        """Scrape up to 100 URLs as a background job; wait on it with wait_for_job."""
        return self._post("/v1/batch", t.StartBatchScrapeOptions, options, keywords, {"urls": list(urls), "async": True}, request_timeout)

    def search(self, query: str, options: Optional[t.SearchOptions] = None, *, llm: Optional[t.ByokLlmConfig] = None, request_timeout: Optional[float] = None, **keywords: Any) -> t.SearchResult:
        return self._post("/v1/search", t.SearchOptions, options, keywords, {"query": query}, request_timeout, llm=llm)

    def map(self, url: str, options: Optional[t.MapOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> t.MapResult:
        return self._post("/v1/map", t.MapOptions, options, keywords, {"url": url}, request_timeout)

    def screenshot(self, url: str, options: Optional[t.ScreenshotOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> t.CaptureResult:
        return self._post("/v1/screenshot", t.ScreenshotOptions, options, keywords, {"url": url}, request_timeout)

    def pdf(self, url: str, options: Optional[t.PdfOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> t.CaptureResult:
        return self._post("/v1/pdf", t.PdfOptions, options, keywords, {"url": url}, request_timeout)

    def documents(self, url: str, options: Optional[t.DocumentsOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> t.DocumentsResult:
        """The PDFs (or other documents) a page links to, downloaded."""
        return self._post("/v1/documents", t.DocumentsOptions, options, keywords, {"url": url}, request_timeout)

    def product(self, url: str, options: Optional[t.ProductOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> Dict[str, Any]:
        return self._post("/v1/product", t.ProductOptions, options, keywords, {"url": url}, request_timeout)

    def company(self, url: str, options: Optional[t.CompanyOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> Dict[str, Any]:
        return self._post("/v1/company", t.CompanyOptions, options, keywords, {"url": url}, request_timeout)

    def careers(self, url: str, options: Optional[t.CareersOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> Dict[str, Any]:
        return self._post("/v1/careers", t.CareersOptions, options, keywords, {"url": url}, request_timeout)

    def verify(self, claim: str, options: Optional[t.VerifyOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> Dict[str, Any]:
        """Verify a claim deterministically against supplied URLs or discovered pages."""
        return self._post("/v1/verify", t.VerifyOptions, options, keywords, {"claim": claim}, request_timeout)
    def ir(self, url: str, options: Optional[t.IrOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> Dict[str, Any]:
        """Discover and extract Investor Relations releases, presentations, reports, transcripts and webcasts."""
        return self._post("/v1/ir", t.IrOptions, options, keywords, {"url": url}, request_timeout)

    def diff(self, options: Optional[t.DiffOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> Dict[str, Any]:
        """Compute a deterministic structural diff across two URLs or inline text snapshots."""
        return self._post("/v1/diff", t.DiffOptions, options, keywords, {}, request_timeout)
    def parse(self, options: Optional[t.ParseOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> Dict[str, Any]:
        """Parse a PDF, DOCX, XLSX or PPTX document into structured pages, blocks, tables and markdown."""
        return self._post("/v1/parse", t.ParseOptions, options, keywords, {"async": False}, request_timeout)

    def start_parse(self, options: Optional[t.StartParseOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> t.TaskJob:
        """Parse a large scanned or structured document (up to 200 OCR pages) as a background job."""
        return self._post("/v1/parse", t.StartParseOptions, options, keywords, {"async": True}, request_timeout)

    def entity(self, domain: str, options: Optional[t.EntityOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> Dict[str, Any]:
        """Build a live company digital footprint and alt-data dossier."""
        return self._post("/v1/entity", t.EntityOptions, options, keywords, {"domain": domain}, request_timeout)

    def grid(self, options: Optional[t.GridOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> Dict[str, Any]:
        """Enrich an entities-by-columns table synchronously with cited cells."""
        return self._post("/v1/grid", t.GridOptions, options, keywords, {"async": False}, request_timeout)

    def start_grid(self, options: Optional[t.StartGridOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> t.TaskJob:
        """Enrich an entities-by-columns table as a background job."""
        return self._post("/v1/grid", t.StartGridOptions, options, keywords, {"async": True}, request_timeout)

    def extract(self, options: Optional[t.ExtractOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> t.ExtractResult:
        """Extraction, answered in this request."""
        return self._post("/v1/extract", t.ExtractOptions, options, keywords, {"async": False}, request_timeout)

    def start_extract(self, options: Optional[t.StartExtractOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> t.TaskJob:
        """Extraction as a background job; wait on it with wait_for_job."""
        return self._post("/v1/extract", t.StartExtractOptions, options, keywords, {"async": True}, request_timeout)

    def research(self, query: str, options: Optional[t.ResearchOptions] = None, *, llm: Optional[t.ByokLlmConfig] = None, request_timeout: Optional[float] = None, **keywords: Any) -> Dict[str, Any]:
        return self._post("/v1/research", t.ResearchOptions, options, keywords, {"query": query, "async": False, "stream": False}, request_timeout, llm=llm)

    def start_research(self, query: str, options: Optional[t.StartResearchOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> t.TaskJob:
        return self._post("/v1/research", t.StartResearchOptions, options, keywords, {"query": query, "async": True}, request_timeout)

    def research_stream(self, query: str, options: Optional[t.ResearchOptions] = None, *, llm: Optional[t.ByokLlmConfig] = None, request_timeout: Optional[float] = None, **keywords: Any) -> Iterator[t.ResearchEvent]:
        """Research as it happens: each {"event", "data"} the API streams, ending with the result."""
        response = self._post("/v1/research", t.ResearchOptions, options, keywords, {"query": query, "stream": True}, request_timeout, stream=True, llm=llm)
        return _events(response)

    def catalog(self, url: str, options: Optional[t.CatalogOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> Dict[str, Any]:
        return self._post("/v1/catalog", t.CatalogOptions, options, keywords, {"url": url, "async": False}, request_timeout)

    def start_catalog(self, url: str, options: Optional[t.StartCatalogOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> t.TaskJob:
        return self._post("/v1/catalog", t.StartCatalogOptions, options, keywords, {"url": url, "async": True}, request_timeout)

    def start_crawl(self, url: str, options: Optional[t.CrawlOptions] = None, *, request_timeout: Optional[float] = None, **keywords: Any) -> t.CrawlJob:
        """Starts a crawl; it runs in the background as a job."""
        return self._post("/v1/crawl", t.CrawlOptions, options, keywords, {"url": url}, request_timeout)

    def crawl(self, url: str, options: Optional[t.CrawlOptions] = None, *, poll_interval: float = 5.0, wait_timeout: float = 900.0, request_timeout: Optional[float] = None, **keywords: Any) -> t.CrawlJob:
        """Crawls and waits for the job to finish, returning it with every page."""
        started = self.start_crawl(url, options, request_timeout=request_timeout, **keywords)
        return self.wait_for_job(started["id"], poll_interval=poll_interval, timeout=wait_timeout)  # type: ignore[return-value]

    def job(self, id: str, *, offset: Optional[int] = None, limit: Optional[int] = None, include_content: Optional[bool] = None, request_timeout: Optional[float] = None) -> t.Job:
        """A job by id; for a crawl, offset, limit and include_content page through its pages."""
        return self._http.send("GET", f"/v1/jobs/{_segment(id, 'id')}", query={"offset": offset, "limit": limit, "includeContent": include_content}, timeout=request_timeout)

    def cancel_job(self, id: str, *, request_timeout: Optional[float] = None) -> t.Job:
        return self._http.send("DELETE", f"/v1/jobs/{_segment(id, 'id')}", timeout=request_timeout)

    def wait_for_job(self, id: str, *, poll_interval: float = 5.0, timeout: float = 900.0) -> t.Job:
        """Polls a job until it completes, fails or is cancelled, and returns it.
        A poll is a request against the key's per-minute limit, so the default
        interval is five seconds."""
        if poll_interval < 0.25:
            raise ValueError("poll_interval must be at least 0.25 seconds")
        deadline = time.monotonic() + timeout
        while True:
            job = self.job(id)
            if job["status"] in _TERMINAL:
                return job
            if time.monotonic() + poll_interval > deadline:
                raise VitnaError(f"Job {id} was still {job['status']} after {timeout} seconds.", code="job_wait_timeout")
            time.sleep(poll_interval)

    def crawl_pages(self, id: str, *, include_content: bool = True) -> Iterator[Dict[str, Any]]:
        """A crawl's pages, a hundred to a request."""
        offset: Optional[int] = 0
        while offset is not None:
            job = self.job(id, offset=offset, limit=100, include_content=include_content)
            yield from job.get("pages", [])
            offset = (job.get("pagination") or {}).get("nextOffset")

    def browser_connection(
        self,
        options: Optional[t.BrowserConnectionOptions] = None,
        **keywords: Any,
    ) -> t.BrowserConnection:
        """Build the authenticated WebSocket URL and headers for Playwright or Stagehand over /v1/browser."""
        params = _body(t.BrowserConnectionOptions, options, keywords)
        country = params.get("country")
        network = params.get("network")
        session = params.get("session")
        profile_id = params.get("profileId")
        profile_ttl = params.get("profileTtlSeconds")
        byo_proxy = params.get("byoProxy")
        allow_auth_post = params.get("allowAuthPost")
        allowed_origins = params.get("allowedOrigins")
        persist = params.get("persist")
        language = params.get("language")
        timezone = params.get("timezone")
        if country is not None and (not isinstance(country, str) or not re.fullmatch(r"[A-Z]{2}", country)):
            raise ValueError("country must be two uppercase letters")
        if network is not None and network not in ("auto", "datacenter", "isp", "residential"):
            raise ValueError("network must be auto, datacenter, isp, or residential")
        if session is not None and (not isinstance(session, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", session)):
            raise ValueError("session must be 1 to 64 letters, numbers, underscores, or hyphens")
        if profile_id is not None and (not isinstance(profile_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", profile_id)):
            raise ValueError("profileId must be 1 to 64 letters, numbers, underscores, or hyphens")
        if profile_id is not None and session is not None and session != profile_id:
            raise ValueError("provide profileId or session, not conflicting identifiers")
        if profile_ttl is not None:
            if profile_id is None:
                raise ValueError("profileTtlSeconds requires profileId")
            if isinstance(profile_ttl, bool) or not isinstance(profile_ttl, int) or not (1 <= profile_ttl <= 604_800):
                raise ValueError("profileTtlSeconds must be an integer from 1 to 604800")
        if persist is not None and not isinstance(persist, bool):
            raise ValueError("persist must be a boolean")
        if persist is True and not session and not profile_id:
            raise ValueError("persist requires a session or profileId")
        if persist is False and profile_id is not None:
            raise ValueError("profileId always persists state and cannot be combined with persist=False")
        extra_headers: Dict[str, str] = {}
        if byo_proxy is not None:
            if not isinstance(byo_proxy, str) or not byo_proxy.strip() or len(byo_proxy) > 2048 or _has_control(byo_proxy):
                raise ValueError("byoProxy must be a valid http(s) proxy URL")
            parsed_proxy = urllib.parse.urlsplit(byo_proxy.strip())
            if parsed_proxy.scheme not in ("http", "https") or not parsed_proxy.hostname:
                raise ValueError("byoProxy must be an http(s) proxy URL")
            if country is not None or (network is not None and network != "auto"):
                raise ValueError("byoProxy cannot be combined with country or managed network routing")
            # Carry BYO proxy in an explicit header so credentials never appear in URLs.
            extra_headers["x-vitna-byo-proxy"] = byo_proxy.strip()
        if allow_auth_post is not None and not isinstance(allow_auth_post, bool):
            raise ValueError("allowAuthPost must be a boolean")
        normalized_origins: Optional[List[str]] = None
        if allow_auth_post is True:
            if not isinstance(allowed_origins, (list, tuple)) or not allowed_origins or len(allowed_origins) > 20:
                raise ValueError("allowAuthPost=True requires allowedOrigins with 1 to 20 HTTPS origins")
            seen_origins: List[str] = []
            for origin in allowed_origins:
                if not isinstance(origin, str) or not origin.strip():
                    raise ValueError("allowedOrigins entries must be HTTPS origins")
                parsed_origin = urllib.parse.urlsplit(origin.strip())
                if (
                    parsed_origin.scheme != "https"
                    or not parsed_origin.netloc
                    or "@" in parsed_origin.netloc
                    or parsed_origin.path not in ("", "/")
                    or parsed_origin.query
                    or parsed_origin.fragment
                ):
                    raise ValueError("allowedOrigins entries must be bare https:// origins")
                canonical = f"https://{parsed_origin.netloc}"
                if canonical not in seen_origins:
                    seen_origins.append(canonical)
            normalized_origins = seen_origins
        elif allowed_origins is not None:
            raise ValueError("allowedOrigins requires allowAuthPost=True")
        if language is not None and (not isinstance(language, str) or not language or len(language) > 35 or not re.fullmatch(r"[A-Za-z0-9-]+", language)):
            raise ValueError("language must be a BCP 47 language tag")
        if timezone is not None and (not isinstance(timezone, str) or not timezone or len(timezone) > 64 or not re.fullmatch(r"[A-Za-z0-9_./+-]+", timezone)):
            raise ValueError("timezone must be an IANA timezone name")
        return self._http.ws_connection(
            "/v1/browser",
            query={
                "country": country,
                "network": network,
                "session": session,
                "profileId": profile_id,
                "profileTtlSeconds": profile_ttl,
                "allowAuthPost": allow_auth_post,
                "allowedOrigins": normalized_origins,
                "persist": persist,
                "language": language,
                "timezone": timezone,
            },
            extra_headers=extra_headers,
        )

    def browser_ws_url(
        self,
        options: Optional[t.BrowserConnectionOptions] = None,
        **keywords: Any,
    ) -> str:
        """Return the authenticated WebSocket URL (wss://.../v1/browser?...) for CDP clients."""
        return self.browser_connection(options, **keywords)["url"]

    def connect_browser(
        self,
        options: Optional[t.BrowserConnectionOptions] = None,
        *,
        driver: str = "playwright",
        playwright: Any = None,
        stagehand: Any = None,
        cdp_options: Optional[Mapping[str, Any]] = None,
        **keywords: Any,
    ) -> Any:
        """One-line CDP browser connection helper for Playwright or Stagehand."""
        if driver not in ("playwright", "stagehand"):
            raise ValueError("driver must be 'playwright' or 'stagehand'")
        conn = self.browser_connection(options, **keywords)
        extra = dict(cdp_options or {})
        merged_headers = {**dict(extra.pop("headers", None) or {}), **conn["headers"]}
        if driver == "playwright":
            pw = playwright
            if pw is None:
                try:
                    from playwright.sync_api import sync_playwright  # type: ignore[import-not-found]
                except ImportError as error:
                    raise VitnaError(
                        "Playwright is not installed. Install playwright or pass playwright=...",
                        code="driver_not_installed",
                    ) from error
                pw = sync_playwright().start()
            chromium = getattr(pw, "chromium", pw)
            connector = getattr(chromium, "connect_over_cdp", None)
            if not callable(connector):
                raise TypeError("playwright must provide chromium.connect_over_cdp or connect_over_cdp")
            return connector(conn["url"], headers=merged_headers, **extra)
        sh = stagehand
        if sh is None:
            try:
                import stagehand as sh_mod  # type: ignore[import-not-found]
            except ImportError as error:
                raise VitnaError(
                    "Stagehand is not installed. Install stagehand or pass stagehand=...",
                    code="driver_not_installed",
                ) from error
            sh = sh_mod
        if callable(getattr(sh, "create", None)):
            return sh.create(cdp_url=conn["url"], ws_url=conn["url"], headers=merged_headers, **extra)
        ctor = sh if callable(sh) else getattr(sh, "Stagehand", None)
        if not callable(ctor):
            raise TypeError("stagehand must be a Stagehand class, callable, or module exporting Stagehand")
        local_opts = {**dict(extra.pop("local_browser_launch_options", None) or {}), "cdp_url": conn["url"], "headers": merged_headers}
        return ctor(env="LOCAL", local_browser_launch_options=local_opts, **extra)

    def clear_session(self, session: str, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        """Clears a persistent browser session."""
        return self._http.send("DELETE", f"/v1/sessions/{_segment(session, 'session')}", timeout=request_timeout)

    def status(self, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/v1/status", timeout=request_timeout)

    def usage(self, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/v1/usage", timeout=request_timeout)


class _Keys(_Resource):
    def list(self, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/v1/keys", timeout=request_timeout)

    def create(self, *, label: Optional[str] = None, expires_at: Optional[str] = None, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("POST", "/v1/keys", body=_key_body(label, expires_at), timeout=request_timeout)

    def revoke(self, id: str, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("DELETE", f"/v1/keys/{_segment(id, 'id')}", timeout=request_timeout)

    def rotate(self, id: str, *, label: Optional[str] = None, expires_at: Optional[str] = None, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("POST", f"/v1/keys/{_segment(id, 'id')}/rotate", body=_key_body(label, expires_at), timeout=request_timeout)


def _key_body(label: Optional[str], expires_at: Optional[str]) -> Dict[str, Any]:
    return {name: value for name, value in (("label", label), ("expiresAt", expires_at)) if value is not None}


class VitnaAccount:
    """The account routes, which take the account owner's token rather than an API key."""

    def __init__(self, owner_token: str, *, base_url: str = DEFAULT_BASE_URL, max_retries: int = 2, timeout: float = 60.0, opener: Optional[Opener] = None) -> None:
        self._http = _Transport(owner_token, base_url, max_retries, timeout, opener)
        self.keys = _Keys(self._http)

    @staticmethod
    def activate(activation_token: str, *, label: Optional[str] = None, base_url: str = DEFAULT_BASE_URL, opener: Optional[Opener] = None) -> Dict[str, Any]:
        """Turns an activation token into an account; needs no credential of its own."""
        body: Dict[str, Any] = {"activationToken": activation_token}
        if label is not None:
            body["label"] = label
        return _Transport(None, base_url, 0, 60.0, opener).send("POST", "/v1/accounts/activate", body=body)

    def account(self, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/v1/account", timeout=request_timeout)

    def rotate_owner_token(self, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("POST", "/v1/account/rotate", body={}, timeout=request_timeout)

    def invoice(self, month: str, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        """The usage statement for one month, such as "2026-10"."""
        if not isinstance(month, str) or not re.fullmatch(r"\d{4}-\d{2}", month):
            raise ValueError("month must look like 2026-10")
        return self._http.send("GET", f"/v1/invoices/{month}", timeout=request_timeout)


def _has_control(text: str) -> bool:
    return any(unicodedata.category(ch) == "Cc" for ch in text)


def _lane_name(value: Any, fallback: str, name: str) -> str:
    lane = fallback if value is None else value
    if not isinstance(lane, str) or not lane or len(lane) > 200 or _has_control(lane):
        raise TypeError(f"model.{name} must be a lane or model name of 1 to 200 characters")
    return lane


def _read_model(model: Any, default_opener: Optional[Opener]) -> Dict[str, Any]:
    if not isinstance(model, Mapping):
        raise TypeError("model is required: {'url': ...} of an OpenAI-compatible chat completions endpoint")
    raw_url = model.get("url")
    if not isinstance(raw_url, str) or not raw_url:
        raise TypeError("model.url must be an http(s) URL")
    parsed = urllib.parse.urlsplit(raw_url)
    if parsed.scheme not in ("https", "http") or not parsed.netloc or "@" in parsed.netloc:
        raise TypeError("model.url must be an http(s) URL without credentials")
    api_key = model.get("apiKey") if "apiKey" in model else model.get("api_key")
    if api_key is not None and (not isinstance(api_key, str) or not api_key):
        raise TypeError("model.apiKey must be a non-empty string")
    max_tokens = model.get("maxTokens", model.get("max_tokens", 800))
    if isinstance(max_tokens, bool) or not isinstance(max_tokens, int) or not (1 <= max_tokens <= 16_000):
        raise TypeError("model.maxTokens must be an integer from 1 to 16000")
    timeout = model.get("timeout", 120.0)
    if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or timeout <= 0:
        raise TypeError("model.timeout must be a positive number of seconds")
    opener = model.get("opener") or default_opener or (lambda req, secs: urllib.request.urlopen(req, timeout=secs))
    if not callable(opener):
        raise TypeError("model.opener must be callable")
    return {
        "url": raw_url,
        "apiKey": api_key,
        "answer": _lane_name(model.get("answer"), "vitna/search-answer", "answer"),
        "plan": _lane_name(model.get("plan"), "vitna/search-plan", "plan"),
        "maxTokens": max_tokens,
        "timeout": float(timeout),
        "opener": opener,
    }


def _env_key(primary: str, fallback: str = "VITNA_KEY") -> str:
    return os.environ.get(primary) or os.environ.get(fallback) or ""


class VitnaSearch:
    """Vitna Search client: native index search, similarity, stored extraction,
    verbatim research passages, SERP (Google, Bing, URL, async collection),
    and deterministic grounded answering."""

    def __init__(
        self,
        api_key: Optional[str] = None,
        *,
        base_url: str = DEFAULT_SEARCH_URL,
        max_retries: int = 2,
        timeout: float = 60.0,
        opener: Optional[Opener] = None,
    ) -> None:
        token = _env_key("VITNA_SEARCH_KEY") if api_key is None else api_key
        self._http = _Transport(token, base_url, max_retries, timeout, opener, key_hint="VITNA_SEARCH_KEY or VITNA_KEY")
        self._opener = opener

    def _post(
        self,
        path: str,
        kind: Any,
        options: Any,
        keywords: Mapping[str, Any],
        fixed: Mapping[str, Any],
        request_timeout: Optional[float],
        accept_html: bool = False,
        stream: bool = False,
        llm: Optional[Mapping[str, Any]] = None,
    ) -> Any:
        return self._http.send(
            "POST",
            path,
            body=_body(kind, options, keywords, fixed),
            timeout=request_timeout,
            accept_html=accept_html,
            stream=stream,
            llm=llm,
        )

    def request(
        self,
        method: str,
        path: str,
        *,
        body: Any = None,
        query: Optional[Mapping[str, Any]] = None,
        llm: Optional[t.ByokLlmConfig] = None,
        request_timeout: Optional[float] = None,
    ) -> Any:
        """Any route under /v1/, for one this client does not name yet."""
        if not isinstance(path, str) or not path.startswith("/v1/"):
            raise ValueError("path must start with /v1/")
        return self._http.send(method, path, body=body, query=query, timeout=request_timeout, llm=llm)

    def search(
        self,
        query: str,
        options: Optional[t.IndexSearchOptions] = None,
        *,
        llm: Optional[t.ByokLlmConfig] = None,
        request_timeout: Optional[float] = None,
        **keywords: Any,
    ) -> Dict[str, Any]:
        return self._post("/v1/search", t.IndexSearchOptions, options, keywords, {"query": query}, request_timeout, llm=llm)

    def similar(
        self,
        url: str,
        options: Optional[t.SimilarOptions] = None,
        *,
        llm: Optional[t.ByokLlmConfig] = None,
        request_timeout: Optional[float] = None,
        **keywords: Any,
    ) -> Dict[str, Any]:
        return self._post("/v1/similar", t.SimilarOptions, options, keywords, {"url": url}, request_timeout, llm=llm)

    def extract(
        self,
        url: str,
        options: Optional[t.SearchExtractOptions] = None,
        *,
        request_timeout: Optional[float] = None,
        **keywords: Any,
    ) -> Dict[str, Any]:
        return self._post("/v1/extract", t.SearchExtractOptions, options, keywords, {"url": url}, request_timeout)

    def contents(
        self,
        urls: Sequence[str],
        options: Optional[t.BatchContentsOptions] = None,
        *,
        llm: Optional[t.ByokLlmConfig] = None,
        request_timeout: Optional[float] = None,
        **keywords: Any,
    ) -> Dict[str, Any]:
        """Batch-hydrate stored index contents and optional bounded livecrawl for 1 to 20 URLs via POST /v1/contents."""
        return self._post("/v1/contents", t.BatchContentsOptions, options, keywords, {"urls": list(urls)}, request_timeout, llm=llm)

    def research(
        self,
        query: str,
        options: Optional[t.SearchResearchOptions] = None,
        *,
        llm: Optional[t.ByokLlmConfig] = None,
        request_timeout: Optional[float] = None,
        **keywords: Any,
    ) -> Dict[str, Any]:
        return self._post("/v1/research", t.SearchResearchOptions, options, keywords, {"query": query}, request_timeout, llm=llm)

    def synthesize_answer(
        self,
        query: str,
        options: Optional[t.SynthesizeAnswerOptions] = None,
        *,
        llm: Optional[t.ByokLlmConfig] = None,
        request_timeout: Optional[float] = None,
        **keywords: Any,
    ) -> Dict[str, Any]:
        """Server-side grounded answer via POST /v1/answer (extractive, operator model, or per-request BYOK)."""
        return self._post("/v1/answer", t.SynthesizeAnswerOptions, options, keywords, {"query": query, "stream": False}, request_timeout, llm=llm)

    def synthesize_answer_stream(
        self,
        query: str,
        options: Optional[t.SynthesizeAnswerOptions] = None,
        *,
        llm: Optional[t.ByokLlmConfig] = None,
        request_timeout: Optional[float] = None,
        **keywords: Any,
    ) -> Iterator[t.AnswerEvent]:
        """Streaming grounded answer via POST /v1/answer SSE frames (started, sources, delta, grounding, completed)."""
        response = self._post("/v1/answer", t.SynthesizeAnswerOptions, options, keywords, {"query": query, "stream": True}, request_timeout, stream=True, llm=llm)
        return _events(response)

    def job(self, id: str, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", f"/v1/search/jobs/{_segment(id, 'id')}", timeout=request_timeout)

    def serp(
        self,
        query: str,
        options: Optional[t.SerpOptions] = None,
        *,
        request_timeout: Optional[float] = None,
        **keywords: Any,
    ) -> Any:
        normalized_opts = dict(options) if options is not None else None
        if normalized_opts is not None and "google_domain" in normalized_opts and "googleDomain" not in normalized_opts:
            normalized_opts["googleDomain"] = normalized_opts.pop("google_domain")
        return self._post("/v1/serp", t.SerpOptions, normalized_opts, keywords, {"query": query}, request_timeout, accept_html=True)

    def serp_bing(
        self,
        query: str,
        options: Optional[t.SerpBingOptions] = None,
        *,
        request_timeout: Optional[float] = None,
        **keywords: Any,
    ) -> Any:
        return self._post("/v1/serp/bing", t.SerpBingOptions, options, keywords, {"query": query}, request_timeout, accept_html=True)

    def serp_url(
        self,
        url: str,
        options: Optional[t.SerpUrlOptions] = None,
        *,
        request_timeout: Optional[float] = None,
        **keywords: Any,
    ) -> Any:
        return self._post("/request", t.SerpUrlOptions, options, keywords, {"url": url}, request_timeout, accept_html=True)

    def start_serp_collection(
        self,
        query: str,
        options: Optional[t.SerpCollectionOptions] = None,
        *,
        request_timeout: Optional[float] = None,
        **keywords: Any,
    ) -> Dict[str, Any]:
        return self._post("/v1/serp/jobs", t.SerpCollectionOptions, options, keywords, {"query": query}, request_timeout)

    def start_serp_batch(
        self,
        queries: List[Union[str, Mapping[str, Any]]],
        options: Optional[t.SerpBatchOptions] = None,
        *,
        request_timeout: Optional[float] = None,
        **keywords: Any,
    ) -> Dict[str, Any]:
        return self._post("/v1/serp/batch", t.SerpBatchOptions, options, keywords, {"queries": list(queries)}, request_timeout)

    def serp_job(
        self,
        id: str,
        *,
        offset: Optional[int] = None,
        limit: Optional[int] = None,
        include_results: Optional[bool] = None,
        request_timeout: Optional[float] = None,
    ) -> Dict[str, Any]:
        query: Dict[str, Any] = {}
        if offset is not None:
            query["offset"] = offset
        if limit is not None:
            query["limit"] = limit
        if include_results is not None:
            query["includeResults"] = "true" if include_results else "false"
        return self._http.send("GET", f"/v1/serp/jobs/{_segment(id, 'id')}", query=query or None, timeout=request_timeout)

    def cancel_serp_job(self, id: str, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("DELETE", f"/v1/serp/jobs/{_segment(id, 'id')}", timeout=request_timeout)

    def wait_for_serp_job(self, id: str, *, poll_interval: float = 2.0, timeout: float = 360.0) -> Dict[str, Any]:
        if poll_interval < 0.25:
            raise ValueError("poll_interval must be at least 0.25 seconds")
        deadline = time.monotonic() + timeout
        while True:
            response = self.serp_job(id)
            status = (response.get("job") or {}).get("status") if isinstance(response, Mapping) else None
            if status in _SERP_TERMINAL:
                return response
            if time.monotonic() + poll_interval > deadline:
                raise VitnaError(f"SERP job {id} was still {status or 'running'} after {timeout} seconds.", code="job_wait_timeout")
            time.sleep(poll_interval)

    def status(self, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/v1/status", timeout=request_timeout)

    def indexes(self, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/v1/indexes", timeout=request_timeout)

    def answer(self, question: str, options: Optional[t.AnswerOptions] = None, **keywords: Any) -> t.GroundedAnswer:
        """A grounded answer written from verbatim Search passages and verified segment by segment."""
        if not isinstance(question, str) or not question.strip() or len(question) > 1_000 or _has_control(question):
            raise TypeError("question must be 1 to 1,000 characters without control characters")
        params = _body(t.AnswerOptions, options, keywords)
        lanes = _read_model(params.get("model"), self._opener)
        plan_opt = params.get("plan", False)
        if plan_opt is False:
            planned = 0
        elif plan_opt is True:
            planned = MAX_PLANNED_QUERIES
        elif isinstance(plan_opt, Mapping):
            planned = plan_opt.get("maxQueries", plan_opt.get("max_queries"))  # type: ignore[assignment]
        else:
            planned = -1
        if isinstance(planned, bool) or not isinstance(planned, int) or not (0 <= planned <= MAX_PLANNED_QUERIES):
            raise TypeError(f"plan must be a boolean or {{'maxQueries': 1..{MAX_PLANNED_QUERIES}}}")

        asked = question.strip()
        started = time.monotonic()
        filters = {
            key: params[key]
            for key in ("maxSources", "maxCharacters", "domains", "excludeDomains", "maxAgeDays")
            if key in params and params[key] is not None
        }
        calls: List[Dict[str, Any]] = []
        queries = [asked]
        if planned:
            plan_reply = self._complete(lanes, lanes["plan"], plan_messages(asked, planned), calls)
            queries.extend(parse_plan(plan_reply, asked, planned))

        packs = [self.research(query, filters) for query in queries]  # type: ignore[arg-type]
        evidence = merge_evidence(packs)
        reply = (
            self._complete(lanes, lanes["answer"], answer_messages(asked, evidence), calls)
            if evidence["citations"]
            else INSUFFICIENT_EVIDENCE
        )
        try:
            verified = verify_answer(evidence, reply)
        except GroundingError as error:
            raise VitnaError(f"The model's answer could not be checked: {error.message}", code=error.code) from error

        def reported(field: str) -> Optional[float]:
            values: List[float] = []
            for call in calls:
                usage = call.get("usage")
                val = usage.get(field) if isinstance(usage, Mapping) else None
                if isinstance(val, bool) or not isinstance(val, (int, float)):
                    return None
                values.append(val)
            total = sum(values)
            return int(total) if isinstance(total, int) or (isinstance(total, float) and total.is_integer() and field != "cost") else total

        lanes_summary: Dict[str, str] = {"answer": lanes["answer"]}
        if planned:
            lanes_summary["plan"] = lanes["plan"]
        return {
            "question": asked,
            "answer": None if verified["coverage"]["status"] == "insufficient" else verified["supportedText"],
            "segments": verified["segments"],
            "coverage": verified["coverage"],
            "queries": queries,
            "evidence": evidence,
            "generation": {
                "lanes": lanes_summary,
                "calls": [{"lane": c["lane"], "model": c["model"], "id": c["id"]} for c in calls],
                "usage": {
                    "promptTokens": reported("prompt_tokens"),
                    "completionTokens": reported("completion_tokens"),
                    "costUsd": reported("cost"),
                },
            },
            "meta": {
                "requestIds": [
                    pack["meta"]["requestId"]
                    for pack in packs
                    if isinstance(pack, Mapping) and isinstance(pack.get("meta"), Mapping) and isinstance(pack["meta"].get("requestId"), str)
                ],
                "latencyMs": max(0, int((time.monotonic() - started) * 1000)),
                "expansions": [
                    pack["meta"]["expansion"]
                    for pack in packs
                    if isinstance(pack, Mapping) and isinstance(pack.get("meta"), Mapping) and pack["meta"].get("expansion")
                ],
            },
        }

    @staticmethod
    def _complete(lanes: Mapping[str, Any], lane: str, messages: List[Dict[str, str]], calls: List[Dict[str, Any]]) -> str:
        headers = {"content-type": "application/json", "accept": "application/json"}
        if lanes["apiKey"]:
            headers["authorization"] = f"Bearer {lanes['apiKey']}"
        payload = json.dumps({
            "model": lane,
            "messages": messages,
            "temperature": 0,
            "max_tokens": lanes["maxTokens"],
            "stream": False,
        }).encode("utf-8")
        request = urllib.request.Request(lanes["url"], data=payload, method="POST", headers=headers)
        try:
            response = lanes["opener"](request, lanes["timeout"])
            with response:
                raw_bytes = response.read()
        except urllib.error.HTTPError as error:
            try:
                err_body = json.loads(error.read() or b"{}")
            except (ValueError, OSError):
                err_body = {}
            finally:
                error.close()
            err_obj = err_body.get("error") if isinstance(err_body, Mapping) else None
            msg = err_obj.get("message") if isinstance(err_obj, Mapping) and isinstance(err_obj.get("message"), str) else None
            detail = f": {msg}" if msg else "."
            raise VitnaError(f"The model endpoint answered HTTP {error.code} for {lane}{detail}", status=error.code, code="model_error") from None
        except (urllib.error.URLError, OSError) as error:
            reason = getattr(error, "reason", error)
            timed_out = isinstance(reason, (socket.timeout, TimeoutError))
            raise VitnaError(
                f"The model endpoint did not answer within {lanes['timeout']} seconds." if timed_out else "The model endpoint could not be reached.",
                code="model_timeout" if timed_out else "model_unreachable",
            ) from error

        try:
            body = json.loads(raw_bytes)
        except ValueError:
            body = None
        choices = body.get("choices") if isinstance(body, Mapping) else None
        first_choice = choices[0] if isinstance(choices, list) and choices else None
        message = first_choice.get("message") if isinstance(first_choice, Mapping) else None
        content = message.get("content") if isinstance(message, Mapping) else None
        if not isinstance(content, str):
            raise VitnaError(f"The model endpoint returned no message for {lane}.", code="model_invalid_response")
        calls.append({
            "lane": lane,
            "model": body.get("model") if isinstance(body.get("model"), str) else None,
            "id": body.get("id") if isinstance(body.get("id"), str) else None,
            "usage": body.get("usage"),
        })
        return content


class VitnaUnblocker:
    """Vitna Unblocker client: adaptive direct/browser rendering, challenge
    classification, persistent sessions, and rolling SLO telemetry."""

    def __init__(
        self,
        api_key: Optional[str] = None,
        *,
        base_url: str = DEFAULT_UNBLOCKER_URL,
        max_retries: int = 2,
        timeout: float = 60.0,
        opener: Optional[Opener] = None,
    ) -> None:
        token = _env_key("VITNA_UNBLOCK_KEY") if api_key is None else api_key
        self._http = _Transport(token, base_url, max_retries, timeout, opener, key_hint="VITNA_UNBLOCK_KEY or VITNA_KEY")

    def request(
        self,
        method: str,
        path: str,
        *,
        body: Any = None,
        query: Optional[Mapping[str, Any]] = None,
        request_timeout: Optional[float] = None,
    ) -> Any:
        """Any route under /v1/, for one this client does not name yet."""
        if not isinstance(path, str) or not path.startswith("/v1/"):
            raise ValueError("path must start with /v1/")
        return self._http.send(method, path, body=body, query=query, timeout=request_timeout)

    def unblock(
        self,
        url: str,
        options: Optional[t.UnblockOptions] = None,
        *,
        request_timeout: Optional[float] = None,
        **keywords: Any,
    ) -> t.UnblockResult:
        return self._http.send("POST", "/v1/unblock", body=_body(t.UnblockOptions, options, keywords, {"url": url}), timeout=request_timeout)

    def clear_session(self, session: str, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("DELETE", f"/v1/sessions/{_segment(session, 'session')}", timeout=request_timeout)

    def status(self, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/v1/status", timeout=request_timeout)


def browser_ws_url(
    options: Optional[t.BrowserConnectionOptions] = None,
    *,
    api_key: Optional[str] = None,
    base_url: str = DEFAULT_BASE_URL,
    client: Optional[Vitna] = None,
    **keywords: Any,
) -> str:
    """Build the authenticated WebSocket URL for Vitna's Browser CDP API (/v1/browser)."""
    target = client if client is not None else Vitna(api_key=api_key, base_url=base_url)
    return target.browser_ws_url(options, **keywords)


def connect_browser(
    options: Optional[t.BrowserConnectionOptions] = None,
    *,
    api_key: Optional[str] = None,
    base_url: str = DEFAULT_BASE_URL,
    client: Optional[Vitna] = None,
    driver: str = "playwright",
    playwright: Any = None,
    stagehand: Any = None,
    cdp_options: Optional[Mapping[str, Any]] = None,
    **keywords: Any,
) -> Any:
    """One-line Playwright or Stagehand connection helper for Vitna's Browser CDP API."""
    target = client if client is not None else Vitna(api_key=api_key, base_url=base_url)
    return target.connect_browser(
        options,
        driver=driver,
        playwright=playwright,
        stagehand=stagehand,
        cdp_options=cdp_options,
        **keywords,
    )


class VitnaIntelligence:
    """Vitna's public, signed AI infrastructure intelligence and Witness API
    (https://vitna.ai/api/v1). Keyless by default for all public market tapes,
    spreads, attestations, proofs, quote checks, and invoice reconciliation.
    """

    def __init__(
        self,
        api_key: Optional[str] = None,
        *,
        base_url: str = DEFAULT_INTELLIGENCE_URL,
        max_retries: int = 2,
        timeout: float = 30.0,
        opener: Optional[Opener] = None,
    ) -> None:
        self._http = _Transport(api_key, base_url, max_retries, timeout, opener, key_hint="VITNA_KEY")

    def request(
        self,
        method: str,
        path: str,
        *,
        body: Any = None,
        query: Optional[Mapping[str, Any]] = None,
        request_timeout: Optional[float] = None,
    ) -> Any:
        """Any route under /api/v1/, for endpoints not named by a method yet."""
        if not isinstance(path, str) or not path.startswith("/api/v1/"):
            raise ValueError("path must start with /api/v1/")
        return self._http.send(method, path, body=body, query=query, timeout=request_timeout)

    def markets(self, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/api/v1/markets", timeout=request_timeout)

    def tape(
        self,
        component_class: str,
        *,
        currency: Optional[str] = None,
        provider: Optional[str] = None,
        model: Optional[str] = None,
        request_timeout: Optional[float] = None,
    ) -> Dict[str, Any]:
        return self._http.send(
            "GET",
            f"/api/v1/markets/{_segment(component_class, 'component_class')}/tape",
            query={"currency": currency, "provider": provider, "model": model},
            timeout=request_timeout,
        )

    def spreads(
        self,
        component_class: str,
        product: str,
        *,
        currency: Optional[str] = None,
        request_timeout: Optional[float] = None,
    ) -> Dict[str, Any]:
        return self._http.send(
            "GET",
            f"/api/v1/spreads/{_segment(component_class, 'component_class')}/{_segment(product, 'product')}",
            query={"currency": currency},
            timeout=request_timeout,
        )

    def sku_history(
        self,
        slug: str,
        *,
        since: Optional[str] = None,
        until: Optional[str] = None,
        currency: Optional[str] = None,
        request_timeout: Optional[float] = None,
    ) -> Dict[str, Any]:
        return self._http.send(
            "GET",
            f"/api/v1/skus/{_segment(slug, 'slug')}/history",
            query={"since": since, "until": until, "currency": currency},
            timeout=request_timeout,
        )

    def snapshot(self, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/api/v1/snapshot", timeout=request_timeout)

    def rates(self, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/api/v1/rates", timeout=request_timeout)

    def providers(self, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/api/v1/providers", timeout=request_timeout)

    def provider(self, provider_id: str, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", f"/api/v1/providers/{_segment(provider_id, 'provider_id')}", timeout=request_timeout)

    def terms(self, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/api/v1/terms", timeout=request_timeout)

    def provider_terms(self, provider_id: str, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", f"/api/v1/providers/{_segment(provider_id, 'provider_id')}/terms", timeout=request_timeout)

    def litellm_model_prices(self, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/api/v1/gateways/litellm/model-prices.json", timeout=request_timeout)

    def events(
        self,
        *,
        kind: Optional[str] = None,
        provider: Optional[str] = None,
        component_class: Optional[str] = None,
        since: Optional[str] = None,
        limit: Optional[int] = None,
        request_timeout: Optional[float] = None,
    ) -> Dict[str, Any]:
        return self._http.send(
            "GET",
            "/api/v1/events",
            query={"kind": kind, "provider": provider, "class": component_class, "since": since, "limit": limit},
            timeout=request_timeout,
        )

    def switched_off(
        self,
        *,
        model: Optional[str] = None,
        provider: Optional[str] = None,
        request_timeout: Optional[float] = None,
    ) -> Dict[str, Any]:
        return self._http.send("GET", "/api/v1/switched-off", query={"model": model, "provider": provider}, timeout=request_timeout)

    def attestations(self, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/api/v1/attestations", timeout=request_timeout)

    def proof(self, observation_id: Union[str, int], *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", f"/api/v1/observations/{_segment(str(observation_id), 'observation_id')}/proof", timeout=request_timeout)

    def citation(self, observation_id: Union[str, int], *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", f"/api/v1/citations/{_segment(str(observation_id), 'observation_id')}", timeout=request_timeout)

    def evidence(self, sha256: str, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", f"/api/v1/evidence/{_segment(sha256, 'sha256')}", timeout=request_timeout)

    def keys(self, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/api/v1/keys", timeout=request_timeout)

    def quote_check(self, payload: Mapping[str, Any], *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("POST", "/api/v1/quote-check", body=dict(payload), timeout=request_timeout)

    def reconcile(self, payload: Mapping[str, Any], *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("POST", "/api/v1/reconcile", body=dict(payload), timeout=request_timeout)

    def decide(self, payload: Mapping[str, Any], *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("POST", "/api/v1/decide", body=dict(payload), timeout=request_timeout)

    def health(self, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/api/v1/health", timeout=request_timeout)

    def sources_health(self, *, request_timeout: Optional[float] = None) -> Dict[str, Any]:
        return self._http.send("GET", "/api/v1/sources/health", timeout=request_timeout)


class VitnaSuite:
    """Unified Vitna client suite (`web`, `search`, `unblocker`, and keyless `intelligence`)
    sharing one platform key (`vitna_key_...`) and optional custom opener."""

    def __init__(
        self,
        *,
        api_key: Optional[str] = None,
        web_key: Optional[str] = None,
        search_key: Optional[str] = None,
        unblocker_key: Optional[str] = None,
        base_url: Optional[str] = None,
        web_base_url: Optional[str] = None,
        search_base_url: str = DEFAULT_SEARCH_URL,
        unblocker_base_url: str = DEFAULT_UNBLOCKER_URL,
        intelligence_base_url: str = DEFAULT_INTELLIGENCE_URL,
        max_retries: int = 2,
        timeout: Optional[float] = None,
        opener: Optional[Opener] = None,
    ) -> None:
        self._api_key = api_key
        self._web_key = web_key
        self._search_key = search_key
        self._unblocker_key = unblocker_key
        self._web_base_url = web_base_url or base_url or DEFAULT_BASE_URL
        self._search_base_url = search_base_url
        self._unblocker_base_url = unblocker_base_url
        self._max_retries = max_retries
        self._timeout = timeout
        self._opener = opener
        self._web: Optional[Vitna] = None
        self._search: Optional[VitnaSearch] = None
        self._unblocker: Optional[VitnaUnblocker] = None
        self.intelligence = VitnaIntelligence(
            api_key=api_key,
            base_url=intelligence_base_url,
            max_retries=max_retries,
            timeout=timeout if timeout is not None else 30.0,
            opener=opener,
        )

    @property
    def web(self) -> Vitna:
        if self._web is None:
            self._web = Vitna(
                api_key=self._web_key if self._web_key is not None else self._api_key,
                base_url=self._web_base_url,
                max_retries=self._max_retries,
                timeout=self._timeout if self._timeout is not None else 120.0,
                opener=self._opener,
            )
        return self._web

    @property
    def search(self) -> VitnaSearch:
        if self._search is None:
            self._search = VitnaSearch(
                api_key=self._search_key if self._search_key is not None else self._api_key,
                base_url=self._search_base_url,
                max_retries=self._max_retries,
                timeout=self._timeout if self._timeout is not None else 60.0,
                opener=self._opener,
            )
        return self._search

    @property
    def unblocker(self) -> VitnaUnblocker:
        if self._unblocker is None:
            self._unblocker = VitnaUnblocker(
                api_key=self._unblocker_key if self._unblocker_key is not None else self._api_key,
                base_url=self._unblocker_base_url,
                max_retries=self._max_retries,
                timeout=self._timeout if self._timeout is not None else 60.0,
                opener=self._opener,
            )
        return self._unblocker


def create_vitna(
    api_key: Optional[str] = None,
    *,
    web_key: Optional[str] = None,
    search_key: Optional[str] = None,
    unblocker_key: Optional[str] = None,
    base_url: Optional[str] = None,
    web_base_url: Optional[str] = None,
    search_base_url: str = DEFAULT_SEARCH_URL,
    unblocker_base_url: str = DEFAULT_UNBLOCKER_URL,
    intelligence_base_url: str = DEFAULT_INTELLIGENCE_URL,
    max_retries: int = 2,
    timeout: Optional[float] = None,
    opener: Optional[Opener] = None,
) -> VitnaSuite:
    """Create a unified Vitna client suite (`web`, `search`, `unblocker`, and keyless `intelligence`)."""
    return VitnaSuite(
        api_key=api_key,
        web_key=web_key,
        search_key=search_key,
        unblocker_key=unblocker_key,
        base_url=base_url,
        web_base_url=web_base_url,
        search_base_url=search_base_url,
        unblocker_base_url=unblocker_base_url,
        intelligence_base_url=intelligence_base_url,
        max_retries=max_retries,
        timeout=timeout,
        opener=opener,
    )


