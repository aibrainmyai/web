// Run after `tsc` (pnpm --filter @myai/functions test). Tests provider selection.
import { test } from "node:test";
import assert from "node:assert/strict";
import { MODEL_IDS, UNSET_SECRET, pickProvider } from "../lib/assistant/provider.js";

test("Groq wins when its key is set", () => {
  const p = pickProvider({ groq: " gsk_test ", openai: "sk-test" });
  assert.deepEqual(p, { name: "groq", model: MODEL_IDS.groq, url: "https://api.groq.com/openai/v1/chat/completions", key: "gsk_test" });
});

test("OpenAI is used when the Groq key is empty or the placeholder", () => {
  for (const groq of [undefined, "", "  ", UNSET_SECRET]) {
    const p = pickProvider({ groq, openai: "sk-test" });
    assert.equal(p?.name, "openai");
    assert.equal(p?.url, "https://api.openai.com/v1/chat/completions");
    assert.equal(p?.model, MODEL_IDS.openai);
  }
});

test("no provider when neither key is usable", () => {
  assert.equal(pickProvider({ groq: UNSET_SECRET, openai: UNSET_SECRET }), null);
  assert.equal(pickProvider({}), null);
});
