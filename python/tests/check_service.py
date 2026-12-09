"""The Python SDK against the real Web API service, run by tests/sdk-python.test.mjs.

    python check_service.py types    prints each option type's fields, as JSON
    python check_service.py routes   calls every method once, failures and all
    python check_service.py          runs the tests below

The service's address and key arrive as VITNA_TEST_BASE_URL and
VITNA_TEST_KEY; VITNA_TEST_SLOW_BASE_URL is a service whose pages take 1.5 s.
"""

from __future__ import annotations

import contextlib
import email.utils
import io
import json
import os
import sys
import time
import unittest
import urllib.error
from email.message import Message
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from vitna_web import (  # noqa: E402
    DEFAULT_BASE_URL,
    DEFAULT_SEARCH_URL,
    DEFAULT_UNBLOCKER_URL,
    GROUNDING_MIN_OVERLAP,
    GROUNDING_REASONS,
    INSUFFICIENT_EVIDENCE,
    MAX_QUESTION_CHARS,
    SpeculationCache,
    Vitna,
    VitnaAccount,
    VitnaError,
    VitnaSearch,
    VitnaUnblocker,
    browser_ws_url,
    build_benchmark_receipt,
    connect_browser,
    parse_cited_answer,
    question_terms,
    speculate_docs,
    synthesize_grounded_answer,
    verify_answer,
)
from vitna_web import types as t  # noqa: E402

OPTION_TYPES = [
    "ScrapeOptions", "BatchScrapeOptions", "StartBatchScrapeOptions", "SearchOptions", "MapOptions", "CrawlOptions",
    "ExtractOptions", "StartExtractOptions", "ScreenshotOptions", "PdfOptions", "DocumentsOptions", "ProductOptions",
    "CompanyOptions", "CatalogOptions", "StartCatalogOptions", "CareersOptions", "IrOptions", "DiffOptions", "ParseOptions", "StartParseOptions", "EntityOptions", "GridOptions", "StartGridOptions", "ResearchOptions", "StartResearchOptions", "VerifyOptions",
    "MonitorOptions", "IndexSearchOptions", "SimilarOptions", "SearchExtractOptions", "SearchResearchOptions", "SynthesizeAnswerOptions",
    "SerpOptions", "SerpBingOptions", "SerpUrlOptions", "SerpCollectionOptions", "UnblockOptions",
]
RESULT_TYPES = [
    "PageDocument", "ScrapeResult", "BatchScrapeResult", "SearchResult", "MapResult", "ExtractResult", "CaptureResult",
    "DocumentsResult", "DownloadedDocument", "DocumentLink", "TaskJob", "CrawlJob", "InjectionReport", "InjectionFinding",
    "ActionCaptures", "CapturedPage", "CapturedImage", "UnblockResult", "GroundedAnswer",
]


def fields(name):
    kind = getattr(t, name)
    return sorted(kind.__required_keys__ | kind.__optional_keys__)


def client(base=None, **settings):
    return Vitna(os.environ["VITNA_TEST_KEY"], base_url=base or os.environ["VITNA_TEST_BASE_URL"], max_retries=0, **settings)


def touch_routes():
    """Every method once; the harness records which routes arrived."""
    vitna, url = client(), "https://example.com/"
    account = VitnaAccount("vitna_web_owner_x", base_url=os.environ["VITNA_TEST_BASE_URL"], max_retries=0)
    calls = [
        lambda: vitna.scrape(url), lambda: vitna.read(url), lambda: vitna.batch_scrape([url]), lambda: vitna.start_batch_scrape([url]), lambda: vitna.search("desk"), lambda: vitna.map(url),
        lambda: vitna.screenshot(url), lambda: vitna.pdf(url), lambda: vitna.documents(url), lambda: vitna.product(url), lambda: vitna.company(url), lambda: vitna.careers(url), lambda: vitna.verify("A desk costs $199.", urls=[url]), lambda: vitna.ir(url), lambda: vitna.diff(before_text="Old $10.", after_text="New $15.", mode="pricing"), lambda: vitna.parse(url=url), lambda: vitna.start_parse(url=url), lambda: vitna.entity("example.com", modules=["profile"]), lambda: vitna.grid(entities=[{"name": "Acme", "domain": "example.com"}], columns=[{"id": "name", "strategy": "entity", "field": "profile.name"}]), lambda: vitna.start_grid(entities=[{"name": "Acme", "domain": "example.com"}], columns=[{"id": "name", "strategy": "entity", "field": "profile.name"}]),
        lambda: vitna.extract(url=url, selectors={"name": "h1"}), lambda: vitna.start_extract(url=url, selectors={"name": "h1"}),
        lambda: vitna.research("desk", urls=[url], answer=False), lambda: vitna.start_research("desk", urls=[url], answer=False),
        lambda: list(vitna.research_stream("desk", urls=[url], answer=False)),
        lambda: vitna.catalog(url), lambda: vitna.start_catalog(url), lambda: vitna.start_crawl(url, max_pages=1), lambda: vitna.job("ID"), lambda: vitna.cancel_job("ID"),
        lambda: vitna.clear_session("ID"), lambda: vitna.browser_profiles.get("ID"), lambda: vitna.browser_profiles.delete("ID"), lambda: vitna.status(), lambda: vitna.usage(),
        lambda: vitna.monitors.create(url=url, selectors={"price": ".price"}), lambda: vitna.monitors.list(), lambda: vitna.monitors.get("ID"), lambda: vitna.monitors.delete("ID"), lambda: vitna.monitors.check("ID"),
        lambda: vitna.recipes.draft({}), lambda: vitna.recipes.create({}), lambda: vitna.recipes.list(), lambda: vitna.recipes.get("ID"), lambda: vitna.recipes.delete("ID"),
        lambda: vitna.datasets.create({}), lambda: vitna.datasets.list(), lambda: vitna.datasets.get("ID"), lambda: vitna.datasets.delete("ID"), lambda: vitna.datasets.run("ID"), lambda: vitna.datasets.records("ID"), lambda: vitna.datasets.changes("ID"),
        lambda: vitna.published.list(), lambda: vitna.published.get("SLUG"), lambda: vitna.published.records("SLUG"), lambda: vitna.published.changes("SLUG"),
        lambda: vitna.sources.list(), lambda: vitna.sources.get("PROVIDER"), lambda: vitna.sources.find({}), lambda: vitna.sources.run({}),
        lambda: vitna.firehose.read(), lambda: vitna.firehose.events(), lambda: vitna.firehose.backfill({}),
        lambda: account.account(), lambda: account.rotate_owner_token(), lambda: account.invoice("2026-10"), lambda: account.keys.list(), lambda: account.keys.create(), lambda: account.keys.revoke("ID"), lambda: account.keys.rotate("ID"),
        lambda: VitnaAccount.activate("x", base_url=os.environ["VITNA_TEST_BASE_URL"]),
    ]
    for call in calls:
        with contextlib.suppress(VitnaError):
            call()


class Scripted:
    """An opener that answers from a script, recording each request."""

    def __init__(self, answers):
        self.answers, self.requests = list(answers), []

    def __call__(self, request, timeout):
        self.requests.append(request)
        answer = self.answers.pop(0)
        if isinstance(answer, BaseException):
            raise answer
        status, body, headers = answer if len(answer) == 3 else (*answer, {})
        if status >= 400:
            message = Message()
            for name, value in headers.items():
                message[name] = value
            raise urllib.error.HTTPError(request.full_url, status, "error", message, io.BytesIO(json.dumps(body).encode()))
        return Answer(json.dumps(body).encode() if not isinstance(body, bytes) else body)


class Answer(io.BytesIO):
    status = 200


class AgainstTheService(unittest.TestCase):
    def setUp(self):
        self.vitna = client()

    def covers(self, name, value):
        extra = sorted(set(value) - set(fields(name)))
        self.assertEqual(extra, [], f"{name} lacks {extra}")

    def test_reads_pages_in_both_spellings_of_their_options(self):
        conn = self.vitna.browser_connection(
            country="DE",
            network="residential",
            session="checkout_01",
            persist=True,
            language="de-DE",
            timezone="Europe/Berlin",
        )
        self.assertEqual(
            conn["url"].split("/v1/browser", 1)[1],
            "?country=DE&network=residential&session=checkout_01&persist=true&language=de-DE&timezone=Europe%2FBerlin",
        )
        self.assertTrue(conn["url"].startswith(("ws://", "wss://")))
        self.assertTrue(conn["headers"]["authorization"].startswith("Bearer "))
        with self.assertRaises(ValueError):
            self.vitna.browser_connection(persist=True)
        with self.assertRaises(ValueError):
            self.vitna.browser_connection(country="de")

        page = self.vitna.scrape("https://example.com/desk", {"format": "text"}, extract={"selectors": {"price": ".price"}}, max_characters=500)
        self.assertEqual(page["format"], "text")
        self.assertIn("$199", page["content"])
        self.assertEqual(page["data"], {"price": "$199"})
        self.assertTrue(page["meta"]["requestId"])
        self.covers("ScrapeResult", page)
        self.covers("ScrapeResult", self.vitna.read("https://example.com/desk"))
        batch = self.vitna.batch_scrape(["https://example.com/desk", "https://example.com/chair"], format="text", highlights=True)
        self.covers("BatchScrapeResult", batch)
        self.assertEqual(batch["counts"], {"total": 2, "completed": 2, "failed": 0})
        found = self.vitna.search("desk", max_results=3)
        self.covers("SearchResult", found)
        self.assertEqual(sorted(found["results"][0]), ["snippet", "title", "url"])
        self.covers("MapResult", self.vitna.map("https://example.com/"))
        self.covers("ExtractResult", self.vitna.extract(url="https://example.com/desk", selectors={"price": ".price"}))
        self.covers("CaptureResult", self.vitna.screenshot("https://example.com/desk"))
        self.covers("DocumentsResult", self.vitna.documents("https://example.com/desk", max_files=1))

    def test_the_scan_redaction_and_captures_are_declared(self):
        full = self.vitna.scrape("https://example.com/desk", injection="scan", redact=["email"], actions=[{"type": "scrape"}, {"type": "screenshot"}])
        self.covers("ScrapeResult", full)
        self.covers("InjectionReport", full["injection"])
        self.covers("InjectionFinding", full["injection"]["findings"][0])
        self.covers("ActionCaptures", full["actions"])
        self.covers("CapturedPage", full["actions"]["scrapes"][0])
        self.covers("CapturedImage", full["actions"]["screenshots"][0])
        self.assertGreaterEqual(full["redacted"]["email"], 2)
        self.assertNotIn("sales@example.com", json.dumps(full))

    def test_an_option_the_route_does_not_take_is_refused_before_any_request(self):
        opener = Scripted([])
        vitna = Vitna("k", opener=opener)
        with self.assertRaisesRegex(TypeError, "unknown_option"):
            vitna.scrape("https://example.com/", unknown_option=True)
        with self.assertRaisesRegex(TypeError, "unknownOption"):
            vitna.scrape("https://example.com/", {"unknownOption": True})
        self.assertEqual(opener.requests, [])

    def test_waits_on_jobs_and_walks_a_crawl(self):
        task = self.vitna.start_extract(url="https://example.com/desk", selectors={"price": ".price"})
        self.covers("TaskJob", task)
        finished = self.vitna.wait_for_job(task["id"], poll_interval=0.25, timeout=10)
        self.assertEqual(finished["status"], "completed")
        self.covers("TaskJob", finished)
        self.covers("ExtractResult", {**finished["result"], "meta": {}})
        batch_job = self.vitna.start_batch_scrape(["https://example.com/desk"], format="text")
        self.covers("TaskJob", batch_job)
        batch_done = self.vitna.wait_for_job(batch_job["id"], poll_interval=0.25, timeout=10)
        self.assertEqual(batch_done["status"], "completed")
        self.covers("BatchScrapeResult", {**batch_done["result"], "meta": {}})
        crawl = self.vitna.crawl("https://example.com/", max_pages=2, poll_interval=0.25, wait_timeout=10)
        self.assertEqual(crawl["status"], "completed")
        self.covers("CrawlJob", crawl)
        self.assertEqual([page["url"] for page in crawl["pages"]], ["https://example.com/", "https://example.com/chair"])
        for page in crawl["pages"]:
            self.covers("PageDocument", page)
        walked = list(self.vitna.crawl_pages(crawl["id"], include_content=False))
        self.assertEqual([page["url"] for page in walked], [page["url"] for page in crawl["pages"]])
        self.assertNotIn("content", walked[0])
        self.covers("CrawlJob", self.vitna.job(crawl["id"], offset=0, limit=1, include_content=False))

    def test_a_job_past_the_wait_is_reported(self):
        slow = client(os.environ["VITNA_TEST_SLOW_BASE_URL"])
        started = slow.start_crawl("https://example.com/", max_pages=1)
        with self.assertRaises(VitnaError) as caught:
            slow.wait_for_job(started["id"], poll_interval=0.25, timeout=0.5)
        self.assertEqual(caught.exception.code, "job_wait_timeout")
        self.assertIn(slow.cancel_job(started["id"])["status"], ("cancelled", "completed"))

    def test_a_failed_request_carries_the_apis_code_status_and_request_id(self):
        with self.assertRaises(VitnaError) as caught:
            self.vitna.scrape("http://example.com/")
        error = caught.exception
        self.assertEqual((error.status, error.code), (400, "destination_blocked"))
        self.assertTrue(error.request_id)
        with self.assertRaises(VitnaError) as caught:
            Vitna("vitna_web_wrong", base_url=os.environ["VITNA_TEST_BASE_URL"], max_retries=0).status()
        self.assertEqual((caught.exception.status, caught.exception.code), (401, "unauthorized"))

    def test_research_streams_from_the_service(self):
        events = [entry["event"] for entry in self.vitna.research_stream("desk price", urls=["https://example.com/desk"], answer=False)]
        self.assertGreaterEqual(len(events), 2, events)

    def test_vitna_search_routes_serp_and_grounded_answer(self):
        search = VitnaSearch(
            os.environ["VITNA_TEST_SEARCH_KEY"],
            base_url=os.environ["VITNA_TEST_SEARCH_BASE_URL"],
            max_retries=0,
        )
        found = search.search("Jupiter moons", mode="index", max_results=3, contents={"text": True})
        self.assertEqual(found["results"][0]["url"], "https://example.com/jupiter")

        with self.assertRaises(VitnaError) as sim_err:
            search.similar("https://example.com/jupiter", max_results=2)
        self.assertNotIn(sim_err.exception.status, (404, 405))

        extracted = search.extract("https://example.com/jupiter", max_characters=500)
        self.assertIn("95 known moons", extracted["page"]["text"])

        serp_json = search.serp("moons", location="New York,New York,United States", max_results=5)
        self.assertEqual(serp_json["organic"][0]["title"], "Moons Guide")
        self.assertIn("uule=w%2BCAIQICI", serp_json["input"]["original_url"])

        serp_alias = search.serp("moons", {"google_domain": "google.co.uk"})
        self.assertIn("www.google.co.uk", serp_alias["input"]["original_url"])

        serp_api = search.serp("moons", shape="serpapi")
        self.assertEqual(serp_api["search_metadata"]["status"], "Success")
        self.assertEqual(serp_api["organic_results"][0]["title"], "Moons Guide")

        serp_html = search.serp("moons", format="html")
        self.assertIsInstance(serp_html, str)
        self.assertIn("Moons Guide", serp_html)

        bing_res = search.serp_bing("moons", max_results=3)
        self.assertEqual(bing_res["meta"]["engine"], "bing")
        self.assertEqual(bing_res["organic"][0]["title"], "Bing Moons")

        url_res = search.serp_url("https://www.bing.com/search?q=moons&count=2&brd_json=1")
        self.assertEqual(url_res["organic"][0]["title"], "Bing Moons")

        submitted = search.start_serp_collection("moons", max_pages=1)
        finished = search.wait_for_serp_job(submitted["job"]["id"], poll_interval=0.25, timeout=5.0)
        self.assertEqual(finished["job"]["status"], "completed")

        status = search.status()
        self.assertTrue(status)

        listed = search.indexes()
        self.assertTrue(any(entry["id"] == "web" for entry in listed["indexes"]))

        def fake_model(request, timeout):
            body = json.loads(request.data.decode("utf-8"))
            if body["model"] == "vitna/search-plan":
                content = '{"queries": ["Galilean moons", "Jupiter moons"]}'
                usage = {"prompt_tokens": 100, "completion_tokens": 10, "cost": 0.001}
            else:
                user_msg = body["messages"][1]["content"]
                passages = json.loads(user_msg[user_msg.index("[") :])
                first = passages[0]
                rest = passages[1:]
                first_sent = first["text"].split(". ")[0].rstrip(".")
                parts = [f"{first_sent} [{first['id']}].", f"Jupiter has 80 moons in total [{first['id']}]."]
                for p in rest:
                    p_sent = p["text"].split(". ")[0].rstrip(".")
                    parts.append(f"{p_sent} [{p['id']}].")
                content = " ".join(parts)
                usage = {"prompt_tokens": 100, "completion_tokens": 30, "cost": 0.001}
            payload = {
                "id": "gen-1",
                "model": f"{body['model']}-resolved",
                "choices": [{"message": {"role": "assistant", "content": content}}],
                "usage": usage,
            }
            return Answer(json.dumps(payload).encode("utf-8"))

        grounded = search.answer(
            "Jupiter moons",
            model={"url": "http://127.0.0.1:8787/v1/chat/completions", "apiKey": "rk", "opener": fake_model},
            plan=True,
            max_sources=2,
        )
        self.covers("GroundedAnswer", grounded)
        self.assertEqual(grounded["queries"], ["Jupiter moons", "Galilean moons"])
        self.assertEqual([seg["supported"] for seg in grounded["segments"]], [True, False, True])
        self.assertIn("unsupported_number", grounded["segments"][1]["reasons"])
        self.assertNotIn("80 moons", grounded["answer"])
        self.assertIn("Galileo Galilei in 1610", grounded["answer"])
        self.assertEqual(grounded["coverage"]["status"], "partial")
        self.assertEqual(grounded["generation"]["usage"], {"promptTokens": 200, "completionTokens": 40, "costUsd": 0.002})

        # Server-side POST /v1/answer (extractive + SSE stream) and category alias.
        ans = search.synthesize_answer("Jupiter moons", synthesis="extractive", category="personal site")
        self.assertEqual(ans["grounding"]["status"], "matched")
        self.assertIn("95 known moons", ans["answer"])

        stream_events = list(search.synthesize_answer_stream("Jupiter moons", synthesis="extractive"))
        event_names = [ev["event"] for ev in stream_events]
        for expected in ("started", "sources", "delta", "grounding", "completed"):
            self.assertIn(expected, event_names)
        completed = [ev for ev in stream_events if ev["event"] == "completed"][0]
        self.assertEqual(completed["data"]["grounding"]["status"], "matched")

    def test_vitna_unblocker_routes_and_errors(self):
        unblocker = VitnaUnblocker(
            os.environ["VITNA_TEST_UNBLOCK_KEY"],
            base_url=os.environ["VITNA_TEST_UNBLOCK_BASE_URL"],
            max_retries=0,
        )
        res = unblocker.unblock("https://example.com/", wait_for="main")
        self.covers("UnblockResult", res)
        self.assertEqual(res["title"], "Example Unblocked")
        self.assertEqual(res["content"]["text"], "Unblocked body")

        txt = unblocker.unblock("https://example.com/", output="text")
        self.assertEqual(txt["content"], "Unblocked body")

        cleared = unblocker.clear_session("sess-py")
        self.assertEqual(cleared["session"], "sess-py")

        st = unblocker.status()
        self.assertEqual(st["service"], "vitna-unblocker")
        self.assertEqual(st["slo"]["delivered"], 2)

        with self.assertRaises(VitnaError) as caught:
            unblocker.unblock("https://example.com/fail-action", retries=0, actions=[{"type": "click", "selector": "#missing"}])
        self.assertEqual(caught.exception.code, "action_failed")
        self.assertEqual(caught.exception.upstream_status_code, 403)
        self.assertEqual(caught.exception.action, {"index": 0, "type": "click"})

    def test_browser_profiles_connect_helper_and_builtin_recipes(self):
        conn = self.vitna.browser_connection(
            profile_id="acct-crm",
            profile_ttl_seconds=604_800,
            byo_proxy="http://alice:supersecret@proxy.example.com:8080",
            allow_auth_post=True,
            allowed_origins=["https://app.example.com"],
        )
        self.assertNotIn("supersecret", conn["url"])
        self.assertNotIn("byoProxy", conn["url"])
        self.assertEqual(conn["headers"]["x-vitna-byo-proxy"], "http://alice:supersecret@proxy.example.com:8080")
        self.assertIn("profileId=acct-crm", conn["url"])
        self.assertIn("profileTtlSeconds=604800", conn["url"])
        self.assertIn("allowAuthPost=true", conn["url"])
        self.assertEqual(
            browser_ws_url(client=self.vitna, profile_id="acct-crm"),
            self.vitna.browser_ws_url(profile_id="acct-crm"),
        )
        with self.assertRaises(ValueError):
            self.vitna.browser_connection(allow_auth_post=True)
        with self.assertRaises(ValueError):
            self.vitna.browser_connection(byo_proxy="http://proxy.example.com:8080", country="US")

        pw_calls = []

        class FakeChromium:
            def connect_over_cdp(self, ws_url, **kwargs):
                pw_calls.append((ws_url, kwargs))
                return {"kind": "pw"}

        class FakePlaywright:
            chromium = FakeChromium()

        browser = connect_browser(
            client=self.vitna,
            driver="playwright",
            playwright=FakePlaywright(),
            profile_id="acct-crm",
            byo_proxy="http://alice:pw@proxy.example.com:8080",
        )
        self.assertEqual(browser, {"kind": "pw"})
        self.assertIn("profileId=acct-crm", pw_calls[0][0])
        self.assertEqual(pw_calls[0][1]["headers"]["x-vitna-byo-proxy"], "http://alice:pw@proxy.example.com:8080")

        builtins = self.vitna.recipes.list(scope="builtin")
        self.assertTrue(any(r["id"] == "builtin/ecommerce-product-v1" for r in builtins["recipes"]))


class WithoutTheService(unittest.TestCase):
    def test_retries_repeat_only_work_the_api_refused(self):
        limited = (429, {"error": {"code": "rate_limited", "message": "Slow down."}}, {"retry-after": "0"})
        opener = Scripted([limited, (200, {"url": "u", "meta": {"requestId": "r"}})])
        self.assertEqual(Vitna("k", opener=opener).scrape("https://example.com/")["url"], "u")
        self.assertEqual([request.get_method() for request in opener.requests], ["POST", "POST"])
        opener = Scripted([(503, {"error": {"code": "browser_unavailable", "message": "x"}})])
        with self.assertRaises(VitnaError) as caught:
            Vitna("k", opener=opener).scrape("https://example.com/")
        self.assertEqual((caught.exception.code, caught.exception.status, len(opener.requests)), ("browser_unavailable", 503, 1))
        opener = Scripted([(503, {}), urllib.error.URLError(ConnectionRefusedError()), (200, {"service": "vitna-web"})])
        self.assertEqual(Vitna("k", opener=opener, max_retries=2).status()["service"], "vitna-web")
        self.assertEqual(len(opener.requests), 3)
        opener = Scripted([urllib.error.URLError(ConnectionRefusedError())])
        with self.assertRaises(VitnaError) as caught:
            Vitna("k", opener=opener).scrape("https://example.com/")
        self.assertEqual((caught.exception.code, caught.exception.status, len(opener.requests)), ("network_error", None, 1))
        opener = Scripted([limited, limited, limited])
        with self.assertRaises(VitnaError) as caught:
            Vitna("k", opener=opener, max_retries=1).status()
        self.assertEqual((caught.exception.code, caught.exception.retry_after, len(opener.requests)), ("rate_limited", 0.0, 2))
        opener = Scripted([urllib.error.URLError(TimeoutError("timed out"))])
        with self.assertRaises(VitnaError) as caught:
            Vitna("k", opener=opener).status()
        self.assertEqual((caught.exception.code, len(opener.requests)), ("client_timeout", 1))

    def test_a_failed_step_and_the_key_travel(self):
        opener = Scripted([(422, {"error": {"code": "action_failed", "message": "x", "action": {"index": 1, "type": "click"}}, "meta": {"requestId": "req-1"}})])
        with self.assertRaises(VitnaError) as caught:
            Vitna("vitna_web_abc", opener=opener).scrape("https://example.com/", actions=[{"type": "wait", "milliseconds": 1}, {"type": "click", "selector": "#x"}])
        self.assertEqual((caught.exception.action, caught.exception.request_id), ({"index": 1, "type": "click"}, "req-1"))
        self.assertEqual(opener.requests[0].get_header("Authorization"), "Bearer vitna_web_abc")
        self.assertEqual(json.loads(opener.requests[0].data)["actions"][1], {"type": "click", "selector": "#x"})
        opener = Scripted([(201, {})])
        VitnaAccount.activate("t", opener=opener)
        self.assertIsNone(opener.requests[0].get_header("Authorization"))

    def test_path_segments_and_query_values(self):
        for value in ("", ".", ".."):
            with self.assertRaises(ValueError):
                Vitna("k", opener=Scripted([])).job(value)
        opener = Scripted([(200, {}), (200, {})])
        vitna = Vitna("k", opener=opener)
        vitna.job("../status")
        vitna.job("abc", include_content=False, limit=5)
        self.assertEqual(opener.requests[0].full_url, f"{DEFAULT_BASE_URL}/v1/jobs/..%2Fstatus")
        self.assertEqual(opener.requests[1].full_url, f"{DEFAULT_BASE_URL}/v1/jobs/abc?limit=5&includeContent=false")
        with self.assertRaises(ValueError):
            Vitna("")
        with self.assertRaises(ValueError):
            Vitna("k", base_url="ftp://example.com")

    def test_events_split_however_the_network_splits_them(self):
        frames = b'event: progress\ndata: {"stage":"search"}\n\nevent: progress\r\ndata: {"stage":"read",\r\ndata: "pages":2}\r\n\r\nevent: result\ndata: {"answer":null}\n\n'
        opener = Scripted([(200, frames)])
        received = list(Vitna("k", opener=opener).research_stream("desk"))
        self.assertEqual(received, [{"event": "progress", "data": {"stage": "search"}}, {"event": "progress", "data": {"stage": "read", "pages": 2}}, {"event": "result", "data": {"answer": None}}])
        self.assertEqual(opener.requests[0].get_header("Accept"), "text/event-stream")

    def test_speculates_docs_with_bm25_idf_and_typo_tolerance(self):
        corpus = [
            {
                "href": "/docs/attestation",
                "title": "Attestation and Merkle Proofs",
                "heading": None,
                "label": "Attestation",
                "summary": "Verify Ed25519 signatures and SHA-256 Merkle roots.",
                "text": "Every price period is signed with Ed25519 and anchored in a Merkle root.",
            },
            {
                "href": "/docs/api/tape#get-tape",
                "title": "Tape Endpoint",
                "heading": "GET /api/v1/tape",
                "label": "Tape API",
                "summary": "Read the current signed reference tape over HTTP.",
                "text": "GET /api/v1/tape returns JSON with X-Vitna-Signature header.",
            },
        ]
        cache = SpeculationCache()
        staged = cache.speculate(corpus, "How do I verify attesation and merkle signatures")
        self.assertIsNotNone(staged)
        self.assertEqual(staged["entry"]["choice"], "/docs/attestation")
        self.assertEqual(staged["source"]["choice"], "docs_index")
        self.assertTrue(staged["route"]["knowledgeFastPath"])

        resolved = cache.resolve_at_submit(corpus, "How do I verify attesation and merkle signatures?")
        self.assertTrue(resolved["cacheHit"])
        self.assertEqual(resolved["waterfallAtSubmitMs"], 0)

        receipt = build_benchmark_receipt(staged["decisionMs"], speculation_count=2, cache_hit=True)
        self.assertEqual(receipt["vitna"]["speculationCostUsd"], 0)
        self.assertGreater(receipt["sanityJev"]["speculationCostUsd"], 0)

        grounded = synthesize_grounded_answer("verify attestation", staged)
        self.assertEqual(grounded["status"], "grounded")
        self.assertEqual(grounded["citations"][0]["href"], "/docs/attestation")

        none_result = speculate_docs(corpus, "recipe for chocolate sourdough cake")
        self.assertEqual(none_result["entry"]["choice"], "none_of_these")
        self.assertEqual(synthesize_grounded_answer("cake", none_result)["status"], "withheld")

        corpus_3 = [
            *corpus,
            {
                "href": "/docs/unblocker",
                "title": "Unblocker",
                "heading": None,
                "label": "Unblocker",
                "summary": "Headless browser residential proxy for challenge pages.",
                "text": "Handles bot blocks and 403 challenge responses.",
            },
        ]
        symptom_spec = speculate_docs(corpus_3, "blocked by cloudflare bot 403")
        self.assertEqual(symptom_spec["entry"]["choice"], "/docs/unblocker")

        multi_hop = speculate_docs(
            corpus_3,
            "Compare how attestation merkle signatures, /api/v1/tape, and unblocker work together",
        )
        self.assertTrue(multi_hop["entry"]["multiHop"])
        self.assertEqual(len(multi_hop["entry"]["selectedEntries"]), 3)
        multi_synth = synthesize_grounded_answer("compare", multi_hop)
        self.assertEqual(len(multi_synth["citations"]), 3)

    def test_hostile_questions_stay_fast_and_never_raise(self):
        # Before 2026-10-23 each hyphen in a token was its own [\s\-/]+ group,
        # and the groups backtracked exponentially against a run of spaces:
        # 10 hyphens over the 32 spaces below took about a second, and each
        # further hyphen multiplied it. Sized so the old code fails here in
        # seconds rather than hanging the job.
        corpus = [
            {"href": "/docs/gap", "title": "Separator gap", "heading": None, "label": "Gap", "summary": "A page.", "text": "x" + " " * 32 + "z"},
            *[
                {"href": f"/docs/filler-{i}", "title": f"Filler {i}", "heading": None, "label": f"Filler {i}", "summary": "Nothing here.", "text": "Plain words about routing."}
                for i in range(8)
            ],
        ]
        for question in ["x" + "-" * 10 + "y", "status " + "-" * 28, "a-" * 5000, "routing " * 2500, "constructor", "__proto__"]:
            started = time.perf_counter()
            spec = speculate_docs(corpus, question)
            cache = SpeculationCache()
            cache.speculate(corpus, question)
            cache.resolve_at_submit(corpus, question)
            elapsed_ms = (time.perf_counter() - started) * 1000
            self.assertLess(elapsed_ms, 200, f"{question[:24]!r} took {elapsed_ms:.0f} ms")
            self.assertLessEqual(len(spec["question"]), MAX_QUESTION_CHARS)
        self.assertEqual(question_terms("status " + "-" * 28 + " & ...")["rawTerms"], ["status"])

    def test_grounding_verifier_and_answer_validation(self):
        self.assertEqual(DEFAULT_SEARCH_URL, "https://search.vitna.ai")
        self.assertEqual(DEFAULT_UNBLOCKER_URL, "https://unblock.vitna.ai")
        self.assertEqual(GROUNDING_MIN_OVERLAP, 0.45)
        self.assertEqual(len(GROUNDING_REASONS), 7)
        with self.assertRaisesRegex(ValueError, "VITNA_SEARCH_KEY or VITNA_KEY"):
            VitnaSearch("")
        with self.assertRaisesRegex(ValueError, "VITNA_UNBLOCK_KEY or VITNA_KEY"):
            VitnaUnblocker("")

        evidence = {
            "sources": [{"id": "s1", "url": "https://example.org/1", "title": "Bridge"}],
            "citations": [{"id": "c1", "sourceId": "s1", "start": 0, "end": 42, "offsetUnit": "unicode_code_points"}],
            "overview": [{"text": "It opened to pedestrians on May 27, 1937.", "citationIds": ["c1"]}],
            "sections": [],
        }
        # Note: length of "It opened to pedestrians on May 27, 1937." is 41 characters.
        evidence["citations"][0]["end"] = len(evidence["overview"][0]["text"])
        checked = verify_answer(evidence, "It opened to pedestrians on May 27, 1937 [c1]. It cost $90 million [c1].")
        self.assertEqual([s["supported"] for s in checked["segments"]], [True, False])
        self.assertEqual(checked["supportedText"], "It opened to pedestrians on May 27, 1937.")
        self.assertEqual(parse_cited_answer(INSUFFICIENT_EVIDENCE), [])

        search = VitnaSearch("k", opener=Scripted([]))
        for bad_q, bad_opts in [
            ("", {"model": {"url": "http://localhost:8787/v1"}}),
            ("moons", {}),
            ("moons", {"model": {"url": "ftp://example.com"}}),
            ("moons", {"model": {"url": "https://u:p@example.com/v1"}}),
            ("moons", {"model": {"url": "http://localhost:8787/v1"}, "plan": {"maxQueries": 4}}),
        ]:
            with self.assertRaises(TypeError):
                search.answer(bad_q, bad_opts)

    def test_error_handling_retry_after_dates_invalid_json_and_target_status(self):
        opener = Scripted([(502, {"error": {"code": "target_http_error", "message": "Upstream 404", "targetStatus": 404}})])
        with self.assertRaises(VitnaError) as caught:
            Vitna("k", opener=opener, max_retries=0).scrape("https://example.com/")
        self.assertEqual(caught.exception.code, "target_http_error")
        self.assertEqual(caught.exception.upstream_status_code, 404)
        self.assertIsNone(caught.exception.retry_after)

        future = email.utils.formatdate(time.time() + 15, usegmt=True)
        opener = Scripted([(429, {"error": {"code": "rate_limited", "message": "Slow down"}}, {"retry-after": future})])
        with self.assertRaises(VitnaError) as caught:
            Vitna("k", opener=opener, max_retries=0).status()
        self.assertIsNotNone(caught.exception.retry_after)
        self.assertGreaterEqual(caught.exception.retry_after, 10)
        self.assertLessEqual(caught.exception.retry_after, 20)

        opener = Scripted([(200, b"<html>not json</html>", {"content-type": "text/html"})])
        with self.assertRaises(VitnaError) as caught:
            Vitna("k", opener=opener, max_retries=0).status()
        self.assertEqual(caught.exception.code, "invalid_response")
        self.assertEqual(caught.exception.status, 200)

        # BYOK headers travel on both Vitna and VitnaSearch without leaking into JSON bodies.
        opener = Scripted([(200, {"answer": "ok [c1]", "grounding": {"status": "matched"}})])
        VitnaSearch("k", opener=opener, max_retries=0).synthesize_answer(
            "moons",
            synthesis="llm",
            llm={"provider": "openrouter", "model": "openai/gpt-4o-mini", "api_key": "sk-py-byok"},
        )
        req = opener.requests[0]
        self.assertEqual(req.get_header("X-vitna-llm-provider"), "openrouter")
        self.assertEqual(req.get_header("X-vitna-llm-model"), "openai/gpt-4o-mini")
        self.assertEqual(req.get_header("X-vitna-llm-key"), "sk-py-byok")
        self.assertNotIn("sk-py-byok", req.data.decode("utf-8"))


if __name__ == "__main__":
    if sys.argv[1:] == ["types"]:
        print(json.dumps({name: fields(name) for name in OPTION_TYPES + RESULT_TYPES}))
    elif sys.argv[1:] == ["routes"]:
        touch_routes()
    elif sys.argv[1:] == ["grounding"]:
        cases = json.loads(sys.stdin.read())
        print(json.dumps([verify_answer(case["evidence"], case["answer"]) for case in cases]))
    else:
        only_offline = not os.environ.get("VITNA_TEST_BASE_URL")
        suite = unittest.TestLoader().loadTestsFromTestCase(WithoutTheService) if only_offline else unittest.TestLoader().loadTestsFromModule(sys.modules[__name__])
        result = unittest.TextTestRunner(verbosity=2).run(suite)
        sys.exit(0 if result.wasSuccessful() else 1)
