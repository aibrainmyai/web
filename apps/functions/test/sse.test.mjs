// Run after `tsc` (pnpm --filter @myai/functions test). Tests the compiled stream parser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readSseData } from "../lib/assistant/sse.js";

async function collect(parts) {
  const enc = new TextEncoder();
  async function* body() {
    for (const p of parts) yield enc.encode(p);
  }
  const out = [];
  for await (const d of readSseData(body())) out.push(d);
  return out;
}

test("yields each data payload, including [DONE]", async () => {
  assert.deepEqual(await collect(['data: {"a":1}\n\n', 'data: {"b":2}\n\ndata: [DONE]\n\n']), ['{"a":1}', '{"b":2}', "[DONE]"]);
});

test("joins a payload split across network chunks, including mid-way through a multi-byte character", async () => {
  const bytes = new TextEncoder().encode('data: {"t":"Selamat pagi, 你好"}\n\n');
  const cut = bytes.length - 8; // lands inside the Chinese characters
  async function* body() {
    yield bytes.slice(0, cut);
    yield bytes.slice(cut);
  }
  const out = [];
  for await (const d of readSseData(body())) out.push(d);
  assert.deepEqual(out, ['{"t":"Selamat pagi, 你好"}']);
});

test("handles CRLF, comments, other fields and a final event without a blank line", async () => {
  assert.deepEqual(await collect([": keep-alive\r\nevent: x\r\ndata: one\r\n\r\n", "data: two"]), ["one", "two"]);
});

test("joins multi-line data fields with a newline", async () => {
  assert.deepEqual(await collect(["data: a\ndata: b\n\n"]), ["a\nb"]);
});
