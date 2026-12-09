from __future__ import annotations

import json
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python" / "src"))

import vitna_web  # noqa: E402
from vitna_web import (  # noqa: E402
    DEFAULT_BASE_URL,
    DEFAULT_INTELLIGENCE_URL,
    VITNA_TOOL_NAMES,
    Vitna,
    create_vitna,
    create_vitna_tools,
    to_anthropic_tools,
    to_mcp_tools,
    to_openai_responses_tools,
    to_openai_tools,
)


class _MockHandler(BaseHTTPRequestHandler):
    seen_auth: str | None = None
    seen_path: str | None = None

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        if length:
            self.rfile.read(length)
        _MockHandler.seen_auth = self.headers.get("Authorization")
        _MockHandler.seen_path = self.path
        body = json.dumps({"ok": True, "markdown": "# Hello"}).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format: str, *args: object) -> None:
        return


class TestVitnaPythonSdk(unittest.TestCase):
    def test_version_and_defaults(self) -> None:
        self.assertEqual(vitna_web.__version__, "0.3.1")
        self.assertEqual(DEFAULT_BASE_URL, "https://web.vitna.ai")
        self.assertEqual(DEFAULT_INTELLIGENCE_URL, "https://vitna.ai")
        suite = create_vitna(api_key="vitna_key_test")
        self.assertIsInstance(suite.web, Vitna)

    def test_tool_adapters(self) -> None:
        self.assertTrue(len(VITNA_TOOL_NAMES) > 0)
        tools = create_vitna_tools(api_key="vitna_key_test")
        self.assertEqual(len(to_openai_tools(tools)), len(tools))
        self.assertEqual(len(to_openai_responses_tools(tools)), len(tools))
        self.assertEqual(len(to_anthropic_tools(tools)), len(tools))
        self.assertEqual(len(to_mcp_tools(tools)), len(tools))

    def test_scrape_over_loopback(self) -> None:
        server = HTTPServer(("127.0.0.1", 0), _MockHandler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            port = server.server_address[1]
            client = Vitna(api_key="vitna_key_mock", base_url=f"http://127.0.0.1:{port}")
            result = client.scrape("https://example.com", format="markdown")
            self.assertEqual(_MockHandler.seen_auth, "Bearer vitna_key_mock")
            self.assertEqual(_MockHandler.seen_path, "/v1/scrape")
            self.assertEqual(result["markdown"], "# Hello")
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
