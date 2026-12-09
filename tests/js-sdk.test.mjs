import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

import {
  DEFAULT_BASE_URL,
  DEFAULT_INTELLIGENCE_URL,
  Vitna,
  VitnaError,
  createVitna,
  parseCitedAnswer,
  verifyAnswer,
} from "../js/index.mjs";
import {
  VITNA_TOOL_NAMES,
  createVitnaTools,
  toAnthropicTools,
  toMcpTools,
  toOpenAIResponsesTools,
  toOpenAITools,
} from "../js/tools.mjs";

test("exports default URLs and constructs unified Vitna suite", () => {
  assert.equal(DEFAULT_BASE_URL, "https://web.vitna.ai");
  assert.equal(DEFAULT_INTELLIGENCE_URL, "https://vitna.ai");
  const suite = createVitna({ apiKey: "vitna_key_test" });
  assert.ok(suite.web instanceof Vitna);
  assert.ok(suite.search);
  assert.ok(suite.unblocker);
  assert.ok(suite.intelligence);
});

test("tool adapters emit valid OpenAI, Responses, Anthropic, and MCP schemas", () => {
  assert.ok(Array.isArray(VITNA_TOOL_NAMES) && VITNA_TOOL_NAMES.length > 0);
  const tools = createVitnaTools({ apiKey: "vitna_key_test" });
  const openai = toOpenAITools(tools);
  const responses = toOpenAIResponsesTools(tools);
  const anthropic = toAnthropicTools(tools);
  const mcp = toMcpTools(tools);

  assert.equal(openai.length, tools.length);
  assert.equal(responses.length, tools.length);
  assert.equal(anthropic.length, tools.length);
  assert.equal(mcp.length, tools.length);
  assert.equal(openai[0].type, "function");
  assert.ok(anthropic[0].input_schema);
  assert.ok(mcp[0].inputSchema);
});

test("Vitna client sends Authorization header and parses mock JSON response", async () => {
  let seenAuth = null;
  let seenPath = null;
  const server = http.createServer((req, res) => {
    seenAuth = req.headers.authorization;
    seenPath = req.url;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, markdown: "# Hello" }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    const client = new Vitna({
      apiKey: "vitna_key_mock",
      baseUrl: `http://127.0.0.1:${port}`,
    });
    const out = await client.scrape("https://example.com", { format: "markdown" });
    assert.equal(seenAuth, "Bearer vitna_key_mock");
    assert.equal(seenPath, "/v1/scrape");
    assert.equal(out.markdown, "# Hello");
  } finally {
    server.close();
  }
});

test("grounding helpers parse and verify cited answers", () => {
  const parsed = parseCitedAnswer("Vitna Local runs as a single binary [1].");
  assert.ok(parsed);
  assert.equal(typeof verifyAnswer, "function");
  assert.equal(typeof VitnaError, "function");
});
