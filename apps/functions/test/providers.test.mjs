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
  for (const [raw, want] of [["length", "length"], ["content_filter", "refusal"], ["unknown", "other"], [null, "other"]]) {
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

// ---- Stage 4: provider modules ----
import Anthropic from "@anthropic-ai/sdk";
import { createAnthropicAdapter } from "../lib/ai/providers/anthropic.js";
import { createXaiAdapter, XAI_ENDPOINT } from "../lib/ai/providers/xai.js";
import { createOpenAIAdapter, OPENAI_ENDPOINT } from "../lib/ai/providers/openai.js";
import { createGroqAdapter, GROQ_ENDPOINT } from "../lib/ai/providers/groq.js";

/** A stand-in for the SDK's messages.stream(): replays events, then resolves finalMessage(). */
function fakeAnthropic({ events = [], final = null, throws = null } = {}) {
  const calls = [];
  const client = {
    messages: {
      stream(params, options) {
        calls.push({ params, options });
        return {
          async *[Symbol.asyncIterator]() {
            for (const e of events) yield e;
            if (throws) throw throws;
          },
          finalMessage: async () => final,
        };
      },
    },
  };
  return { client, calls };
}

const textDelta = (text) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
const finalMsg = (stop_reason, extra = {}) => ({
  stop_reason,
  usage: { input_tokens: 10, output_tokens: 4, cache_creation_input_tokens: 2, cache_read_input_tokens: 3 },
  ...extra,
});

test("anthropic: sends only model, max_tokens, system, messages (no fallbacks, no thinking) and streams text", async () => {
  const { client, calls } = fakeAnthropic({ events: [textDelta("Hel"), textDelta("lo")], final: finalMsg("end_turn") });
  const req = request({ model: "some-claude-model" });
  const events = await collect(createAnthropicAdapter({ apiKey: "k", client }).stream(req));
  assert.deepEqual(Object.keys(calls[0].params).sort(), ["max_tokens", "messages", "model", "system"]);
  assert.equal(calls[0].params.model, "some-claude-model");
  assert.equal(calls[0].params.max_tokens, 100);
  assert.equal(calls[0].params.system, "SYSTEM");
  assert.equal(calls[0].options.signal, req.signal);
  assert.deepEqual(events, [
    { type: "text", text: "Hel" },
    { type: "text", text: "lo" },
    { type: "usage", inputTokens: 15, outputTokens: 4 },
    { type: "finish", reason: "stop" },
  ]);
});

test("anthropic: refusal is its own finish reason and carries the category", async () => {
  const { client, calls } = fakeAnthropic({
    events: [textDelta("partial")],
    final: finalMsg("refusal", { stop_details: { type: "refusal", category: "cyber" } }),
  });
  const events = await collect(createAnthropicAdapter({ apiKey: "k", client }).stream(request()));
  assert.deepEqual(events.at(-1), { type: "finish", reason: "refusal", refusalCategory: "cyber" });
  assert.equal(calls.length, 1, "a refusal must not trigger a second request");

  const noCat = fakeAnthropic({ final: finalMsg("refusal") });
  const ev2 = await collect(createAnthropicAdapter({ apiKey: "k", client: noCat.client }).stream(request()));
  assert.deepEqual(ev2.at(-1), { type: "finish", reason: "refusal", refusalCategory: null });
});

test("anthropic: max_tokens maps to length, unknown stop reasons to other", async () => {
  for (const [stop, want] of [["max_tokens", "length"], ["stop_sequence", "stop"], ["pause_turn", "other"]]) {
    const { client } = fakeAnthropic({ final: finalMsg(stop) });
    const events = await collect(createAnthropicAdapter({ apiKey: "k", client }).stream(request()));
    assert.deepEqual(events.at(-1), { type: "finish", reason: want }, stop);
  }
});

test("anthropic: SDK errors map to provider errors without the message text", async () => {
  const http = Anthropic.APIError.generate(429, { type: "error", error: { type: "rate_limit_error", message: "echo QUESTION" } }, undefined, new Headers());
  let { client } = fakeAnthropic({ throws: http });
  await assert.rejects(collect(createAnthropicAdapter({ apiKey: "k", client }).stream(request())), (err) => {
    assert.ok(err instanceof ProviderHttpError);
    assert.equal(err.provider, "anthropic");
    assert.equal(err.status, 429);
    assert.equal(err.code, "rate_limit_error");
    assert.ok(!String(err.message).includes("QUESTION"));
    return true;
  });

  // An error event inside an open stream has no status.
  const inStream = new Anthropic.APIError(undefined, { type: "error", error: { type: "overloaded_error", message: "x" } }, undefined, undefined);
  ({ client } = fakeAnthropic({ events: [textDelta("part")], throws: inStream }));
  const seen = [];
  await assert.rejects(
    (async () => { for await (const e of createAnthropicAdapter({ apiKey: "k", client }).stream(request())) seen.push(e); })(),
    (err) => err instanceof ProviderStreamError && err.code === "overloaded_error",
  );
  assert.deepEqual(seen, [{ type: "text", text: "part" }]);

  ({ client } = fakeAnthropic({ throws: new Anthropic.APIConnectionError({ message: "down" }) }));
  await assert.rejects(collect(createAnthropicAdapter({ apiKey: "k", client }).stream(request())), (err) => err instanceof ProviderNetworkError);

  ({ client } = fakeAnthropic({ throws: new Anthropic.APIConnectionTimeoutError() }));
  await assert.rejects(collect(createAnthropicAdapter({ apiKey: "k", client }).stream(request())), (err) => err.name === "TimeoutError");
});

test("anthropic: our own timeout keeps its TimeoutError reason", async () => {
  const signal = AbortSignal.timeout(1);
  await new Promise((r) => setTimeout(r, 10));
  const { client } = fakeAnthropic({ throws: new Anthropic.APIUserAbortError() });
  await assert.rejects(collect(createAnthropicAdapter({ apiKey: "k", client }).stream(request({ signal }))), (err) => err.name === "TimeoutError");
});

/** A fetch stand-in for the non-streamed xAI endpoint. */
function fakeJsonFetch({ status = 200, json = {}, throws = null } = {}) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    if (throws) throw throws;
    return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
  };
  return { impl, calls };
}

test("xai: Responses API request sets store:false and returns text, usage and finish", async () => {
  const { impl, calls } = fakeJsonFetch({
    json: {
      status: "completed",
      output: [
        { type: "reasoning", content: [{ type: "output_text", text: "IGNORED" }] },
        { type: "message", content: [{ type: "output_text", text: "Hello " }, { type: "output_text", text: "there" }] },
      ],
      usage: { input_tokens: 7, output_tokens: 3 },
    },
  });
  const events = await collect(createXaiAdapter("xai-key", impl).stream(request({ model: "some-grok-model" })));
  assert.equal(calls[0].url, XAI_ENDPOINT);
  assert.equal(calls[0].init.headers.Authorization, "Bearer xai-key");
  assert.deepEqual(calls[0].body, {
    model: "some-grok-model",
    instructions: "SYSTEM",
    input: [{ role: "user", content: "QUESTION" }],
    max_output_tokens: 100,
    stream: false,
    store: false,
  });
  assert.deepEqual(events, [
    { type: "text", text: "Hello there" },
    { type: "usage", inputTokens: 7, outputTokens: 3 },
    { type: "finish", reason: "stop" },
  ]);
});

test("xai: incomplete status is other, not stop", async () => {
  const { impl } = fakeJsonFetch({ json: { status: "incomplete", output: [] } });
  const events = await collect(createXaiAdapter("k", impl).stream(request()));
  assert.deepEqual(events, [{ type: "finish", reason: "other" }]);
});

test("xai: HTTP error keeps only the status; network failure is typed", async () => {
  const { impl } = fakeJsonFetch({ status: 401, json: { error: "bad key QUESTION" } });
  await assert.rejects(collect(createXaiAdapter("k", impl).stream(request())), (err) => {
    assert.ok(err instanceof ProviderHttpError);
    assert.equal(err.status, 401);
    assert.equal(err.code, "");
    assert.ok(!String(err.message).includes("QUESTION"));
    return true;
  });
  const down = fakeJsonFetch({ throws: new TypeError("fetch failed") });
  await assert.rejects(collect(createXaiAdapter("k", down.impl).stream(request())), (err) => err instanceof ProviderNetworkError && err.provider === "xai");
});

test("openai and groq modules call their own endpoints with their own names", async () => {
  for (const [make, endpoint, name] of [[createOpenAIAdapter, OPENAI_ENDPOINT, "openai"], [createGroqAdapter, GROQ_ENDPOINT, "groq"]]) {
    const { impl, calls } = fakeFetch({ sse: [JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }), "[DONE]"] });
    const adapter = make("key-" + name, impl);
    assert.equal(adapter.name, name);
    const events = await collect(adapter.stream(request()));
    assert.equal(calls[0].url, endpoint);
    assert.deepEqual(events.filter((e) => e.type === "text"), [{ type: "text", text: "ok" }]);
  }
  assert.equal(OPENAI_ENDPOINT, "https://api.openai.com/v1/chat/completions");
  assert.equal(GROQ_ENDPOINT, "https://api.groq.com/openai/v1/chat/completions");
});

test("malformed frames fail and EOF without finish stays incomplete", async () => {
  for (const malformed of [true, false]) {
    const { impl } = fakeFetch({ sse: malformed ? ["{"] : [chunk("partial")] });
    const adapter = createOpenAICompatibleAdapter({ name: "openai", endpoint: "https://example.test", apiKey: "k", fetchImpl: impl });
    const events = collect(adapter.stream(request()));
    if (malformed) await assert.rejects(events, ProviderStreamError);
    else assert.equal((await events).at(-1).reason, "other");
  }
});

test("compatible provider leaves a stop and tentative meter unconfirmed on early EOF", async () => {
  const { impl, calls } = fakeFetch({ sse: [
    chunk("partial", { finish_reason: "stop" }),
    JSON.stringify({ choices: [], usage: { prompt_tokens: 4, completion_tokens: 2 } }),
  ] });
  const adapter = createOpenAICompatibleAdapter({ name: "openai", apiKey: "fixture", endpoint: "https://example.test", fetchImpl: impl });
  const events = await collect(adapter.stream(request()));
  assert.equal(events.at(-1).reason, "other");
  assert.equal(events.filter(event => event.type === "usage").length, 0);
  assert.equal(calls.length, 1);
});

test("a content filter closes a provisional reply as refused", async () => {
  const { impl } = fakeFetch({ sse: [chunk("provisional"), chunk("", { finish_reason: "content_filter" }), "[DONE]"] });
  const adapter = createOpenAICompatibleAdapter({ name: "openai", apiKey: "fixture", endpoint: "https://example.test", fetchImpl: impl });
  assert.equal((await collect(adapter.stream(request()))).at(-1).reason, "refusal");
});

test("a usage frame before later output cannot settle the final bill", async () => {
  const { impl } = fakeFetch({ sse: [
    JSON.stringify({ choices: [], usage: { prompt_tokens: 8, completion_tokens: 1 } }),
    chunk("later output", { finish_reason: "stop" }), "[DONE]",
  ] });
  const adapter = createOpenAICompatibleAdapter({ name: "groq", apiKey: "fixture", endpoint: "https://example.test", fetchImpl: impl });
  const events = await collect(adapter.stream(request()));
  assert.equal(events.at(-1).reason, "stop");
  assert.equal(events.some(event => event.type === "usage"), false);
});
