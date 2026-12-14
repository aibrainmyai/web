// Run after `tsc` (pnpm --filter @myai/functions test). Provider modules against fake transports only:
// no test in this file reaches a real AI provider.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createOpenAICompatibleAdapter } from "../lib/ai/providers/openaiCompatible.js";
import { ProviderHttpError, ProviderNetworkError, ProviderStreamError } from "../lib/ai/types.js";

const enc = new TextEncoder();

/** A fetch stand-in that records the request and answers with the given SSE lines or status. */
function fakeFetch({ status = 200, sse = [], json = null, throws = null } = {}) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    if (throws) throw throws;
    if (status !== 200) return new Response(JSON.stringify(json ?? {}), { status });
    const stream = new ReadableStream({
      start(c) {
        for (const line of sse) c.enqueue(enc.encode(`data: ${line}\n\n`));
        c.close();
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  return { impl, calls };
}

const request = (overrides = {}) => ({
  model: "test-model",
  system: "SYSTEM",
  messages: [{ role: "user", content: "QUESTION" }],
  maxOutputTokens: 100,
  signal: AbortSignal.timeout(5000),
  ...overrides,
});

async function collect(iter) {
  const out = [];
  for await (const e of iter) out.push(e);
  return out;
}

const chunk = (content, extra = {}) => JSON.stringify({ choices: [{ delta: { content }, ...extra }] });

test("openai-compatible: streams text, usage and a stop finish; sends the Milestone 1 request body", async () => {
  const { impl, calls } = fakeFetch({
    sse: [
      chunk("Hel"),
      chunk("lo", { finish_reason: "stop" }),
      JSON.stringify({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } }),
      "[DONE]",
    ],
  });
  const adapter = createOpenAICompatibleAdapter({ name: "groq", endpoint: "https://example.test/v1/chat/completions", apiKey: "k", fetchImpl: impl });
  const events = await collect(adapter.stream(request()));
  assert.deepEqual(events, [
    { type: "text", text: "Hel" },
    { type: "text", text: "lo" },
    { type: "usage", inputTokens: 12, outputTokens: 3 },
    { type: "finish", reason: "stop" },
  ]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://example.test/v1/chat/completions");
  assert.equal(calls[0].init.headers.Authorization, "Bearer k");
  assert.deepEqual(calls[0].body, {
    model: "test-model",
    messages: [
      { role: "system", content: "SYSTEM" },
      { role: "user", content: "QUESTION" },
    ],
    max_completion_tokens: 100,
    stream: true,
    stream_options: { include_usage: true },
  });
});

test("openai-compatible: finish_reason length maps to length, anything unknown to other", async () => {
  for (const [raw, want] of [["length", "length"], ["content_filter", "other"], [null, "other"]]) {
    const { impl } = fakeFetch({ sse: [chunk("x", raw ? { finish_reason: raw } : {}), "[DONE]"] });
    const adapter = createOpenAICompatibleAdapter({ name: "openai", endpoint: "https://e/x", apiKey: "k", fetchImpl: impl });
    const events = await collect(adapter.stream(request()));
    assert.deepEqual(events.at(-1), { type: "finish", reason: want });
  }
});

test("openai-compatible: an HTTP error becomes ProviderHttpError with status and code only", async () => {
  const { impl } = fakeFetch({ status: 429, json: { error: { code: "rate_limit_exceeded", message: "echo of QUESTION" } } });
  const adapter = createOpenAICompatibleAdapter({ name: "openai", endpoint: "https://e/x", apiKey: "k", fetchImpl: impl });
  await assert.rejects(collect(adapter.stream(request())), (err) => {
    assert.ok(err instanceof ProviderHttpError);
    assert.equal(err.status, 429);
    assert.equal(err.code, "rate_limit_exceeded");
    assert.ok(!err.message.includes("QUESTION"), "the provider's message must not be carried");
    return true;
  });
});

test("openai-compatible: an error event inside the stream becomes ProviderStreamError after earlier text", async () => {
  const { impl } = fakeFetch({ sse: [chunk("partial"), JSON.stringify({ error: { code: "server_error" } })] });
  const adapter = createOpenAICompatibleAdapter({ name: "openai", endpoint: "https://e/x", apiKey: "k", fetchImpl: impl });
  const seen = [];
  await assert.rejects(
    (async () => {
      for await (const e of adapter.stream(request())) seen.push(e);
    })(),
    (err) => err instanceof ProviderStreamError && err.code === "server_error",
  );
  assert.deepEqual(seen, [{ type: "text", text: "partial" }]);
});

test("openai-compatible: a connection failure becomes ProviderNetworkError; a timeout keeps its name", async () => {
  const net = createOpenAICompatibleAdapter({ name: "groq", endpoint: "https://e/x", apiKey: "k", fetchImpl: fakeFetch({ throws: new TypeError("fetch failed") }).impl });
  await assert.rejects(collect(net.stream(request())), (err) => err instanceof ProviderNetworkError && err.provider === "groq");

  const timeout = Object.assign(new Error("timed out"), { name: "TimeoutError" });
  const slow = createOpenAICompatibleAdapter({ name: "groq", endpoint: "https://e/x", apiKey: "k", fetchImpl: fakeFetch({ throws: timeout }).impl });
  await assert.rejects(collect(slow.stream(request())), (err) => err.name === "TimeoutError");
});
