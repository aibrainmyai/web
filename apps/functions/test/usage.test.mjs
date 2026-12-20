// Run after `tsc` (pnpm --filter @myai/functions test). Cost and key rules for usage accounting.
// The Firestore transaction itself is covered by the emulator test (test/emulator).
import { test } from "node:test";
import assert from "node:assert/strict";
import { costFor, usageModelKey } from "../lib/core/repositories/usage.js";
import { MODELS, MOCK_MODEL } from "../lib/ai/registry.js";

test("cost is null without verified pricing, never 0", () => {
  for (const m of [...MODELS, MOCK_MODEL].filter((m) => m.pricing === null)) {
    assert.equal(costFor(m, 1000, 500), null, m.key);
    assert.equal(costFor(m, 0, 0), null, m.key);
  }
});

test("priced Groq route: no cached count reported bills every input token at the full input price", () => {
  const groq = MODELS.find((m) => m.key === "groq:openai/gpt-oss-120b");
  assert.equal(groq.pricing.cachedInputPerMTok, 0.17, "the published cached price stays recorded");
  // The live 20 Dec 2026 answer: 340 tokens in, 157 out, no cached count in Groq's usage report.
  assert.equal(nanoCost(groq, { tokensIn: 340, tokensOut: 157 }), 340 * 330 + 157 * 710);
  assert.equal(nanoCost(groq, { tokensIn: 340, tokensOut: 157, reasoning: 34 }), 223670);
  assert.equal(costFor(groq, 340, 157), 0.00022367);
  // A reported count is still used, and an invalid one is still unknown.
  assert.equal(nanoCost(groq, { tokensIn: 340, cachedInput: 100, tokensOut: 157 }), 240 * 330 + 100 * 170 + 157 * 710);
  assert.equal(nanoCost(groq, { tokensIn: 340, cachedInput: 341, tokensOut: 157 }), null);
  assert.equal(nanoCost(groq, { tokensIn: 340, cachedInput: -1, tokensOut: 157 }), null);
});

test("cost is computed only from pricing that is present", () => {
  const priced = { key: "x:y", provider: "x", modelId: "y", pricing: { inputPerMTok: 2, outputPerMTok: 10 } };
  assert.equal(costFor(priced, 1_000_000, 100_000), 3);
  assert.equal(costFor(priced, 0, 0), 0);
});

test("usage keys are Firestore-safe and distinct per model", () => {
  assert.equal(usageModelKey("groq:openai/gpt-oss-120b"), "groq__openai_gpt-oss-120b");
  assert.equal(usageModelKey("openai:gpt-5.4-nano"), "openai__gpt-5.4-nano");
  assert.equal(usageModelKey("mock:mock"), "mock__mock");
  const keys = [...MODELS, MOCK_MODEL].map((m) => usageModelKey(m.key));
  assert.equal(new Set(keys).size, keys.length);
  for (const k of keys) assert.match(k, /^[A-Za-z0-9_.-]+$/);
});

import { addCost } from "../lib/core/repositories/usage.js";

test("running cost totals: null is sticky, numbers add only to numbers", () => {
  assert.equal(addCost(undefined, null), null, "first unpriced call");
  assert.equal(addCost(undefined, 0.5), 0.5, "first priced call");
  assert.equal(addCost(0.5, 0.25), 0.75);
  assert.equal(addCost(null, 0.25), null, "a priced call cannot turn unavailable into a number");
  assert.equal(addCost(0.5, null), null, "an unpriced call makes the total unavailable");
  assert.equal(addCost(0, null), null, "a pre-Milestone-2 zero does not hide unpriced usage");
});

import { nanoCost } from "../lib/core/repositories/usage.js";
import { upperBound } from "../lib/core/repositories/budget.js";

test("only verified bounds permit paid dispatch, cache and reasoning are subsets", () => {
  // Only the priced Groq development route has a bound: 131,072 tokens in at $0.33 plus 8,192 out at $0.71 per million.
  for (const model of MODELS) assert.equal(upperBound(model), model.key === "groq:openai/gpt-oss-120b" ? 49070080 : null, model.key);
  const model = { provider: "openai", capabilities: { contextTokens: 10000, maxOutputTokens: 8192 },
    pricing: { inputPerMTok: 2, outputPerMTok: 3, cachedInputPerMTok: 1, source: "fixture", checkedOn: "fixture" } };
  assert.equal(upperBound(model), 44576000);
  assert.equal(nanoCost(model, { tokensIn: 10, cachedInput: 4, tokensOut: 5, reasoning: 3 }), 31000);
  assert.equal(nanoCost(model, { tokensIn: 0, cachedInput: 0, tokensOut: 0 }), 0);
  assert.equal(nanoCost(model, { tokensIn: 10, tokensOut: 0 }), 20000, "no cached count: all input at the full price");
  assert.equal(nanoCost(model, { tokensIn: null, tokensOut: 0 }), null);
});

test("reasoning subset cannot exceed measured output", () => {
  const model = { pricing: { inputPerMTok: 1, outputPerMTok: 1 } };
  assert.equal(nanoCost(model, { tokensIn: 3, tokensOut: 2, reasoning: 4 }), null);
});
