// Run after `tsc` (pnpm --filter @myai/functions test). What getAssistantModels shows each user.
import { test } from "node:test";
import assert from "node:assert/strict";
import { describeModels } from "../lib/ai/modelInfo.js";

const PERSONAS = ["hang-tuah", "hang-jebat", "hang-lekir"];
const NONE = { "hang-tuah": null, "hang-jebat": null, "hang-lekir": null };
const PLAN = ["gpt-5.4-nano", "gpt-5.4-mini"];
const PROD = { GCLOUD_PROJECT: "myai-prod" };

test("production: OpenAI, unverified, not dev-only; Groq key ignored", () => {
  const out = describeModels(PERSONAS, NONE, { groq: "gsk", openai: "sk" }, PLAN, PROD);
  assert.equal(out.length, 3);
  for (const m of out) {
    assert.deepEqual(
      { provider: m.provider, modelId: m.modelId, status: m.status, devOnly: m.devOnly, mock: m.mock, available: m.available, problem: m.problem },
      { provider: "openai", modelId: "gpt-5.4-nano", status: "unverified", devOnly: false, mock: false, available: true, problem: null },
    );
    assert.equal(m.providerName, "OpenAI");
  }
});

test("dev project: Groq shown as development only; not_in_plan when the plan lacks it", () => {
  const [m] = describeModels(["hang-tuah"], NONE, { groq: "gsk", openai: "sk" }, PLAN, { GCLOUD_PROJECT: "myai-fc5fa" });
  assert.equal(m.provider, "groq");
  assert.equal(m.devOnly, true);
  assert.equal(m.status, "verified");
  assert.equal(m.available, false);
  assert.equal(m.problem, "not_in_plan");
});

test("mock in the demo emulator", () => {
  const env = { GCLOUD_PROJECT: "demo-myai", FUNCTIONS_EMULATOR: "true", AI_PROVIDER_OVERRIDE: "mock" };
  const [m] = describeModels(["hang-tuah"], NONE, {}, ["mock"], env);
  assert.equal(m.mock, true);
  assert.equal(m.providerName, "Mock (local testing)");
  assert.equal(m.available, true);
});

test("problems are reported without details or keys", () => {
  const [a] = describeModels(["hang-tuah"], NONE, {}, PLAN, PROD);
  assert.equal(a.problem, "not_configured");
  assert.equal(a.modelId, null);
  const [b] = describeModels(["hang-tuah"], { "hang-tuah": "openai:gpt-6-luna" }, { openai: "sk-secret" }, PLAN, PROD);
  assert.equal(b.problem, "assignment_invalid");
  assert.equal(b.available, false);
  assert.ok(!JSON.stringify([a, b]).includes("sk-secret"));
  assert.ok(!JSON.stringify(b).includes("gpt-6-luna"), "a rejected assignment is not revealed");
});
