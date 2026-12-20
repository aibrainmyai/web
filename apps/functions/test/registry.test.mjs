// Run after `tsc` (pnpm --filter @myai/functions test). Model registry, Groq gate and route selection.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MODELS,
  DEFAULT_MODELS,
  GROQ_ALLOWED_PROJECTS,
  UNSET_SECRET,
  findModel,
  groqAllowed,
  isLocalEmulator,
  resolveRoute,
  runtimeProject,
} from "../lib/ai/registry.js";
import { adapterFor } from "../lib/ai/providers/index.js";

const PROD = { GCLOUD_PROJECT: "myai-prod" };
const DEV = { GCLOUD_PROJECT: "myai-fc5fa" };
const EMU = { GCLOUD_PROJECT: "demo-myai", FUNCTIONS_EMULATOR: "true" };
const KEYS = { groq: " gsk_test ", openai: "sk-test" };

test("registry: no invented pricing or capabilities; no Anthropic or xAI models yet", () => {
  const source = "https://console.groq.com/docs/model/openai/gpt-oss-120b";
  for (const m of MODELS) {
    if (m.key === DEFAULT_MODELS.groq) {
      // Figures as printed on Groq's model card, checked 20 Dec 2026.
      assert.deepEqual(m.pricing, { inputPerMTok: 0.33, cachedInputPerMTok: 0.17, outputPerMTok: 0.71, source, checkedOn: "2026-12-20" });
      assert.deepEqual(m.capabilities, { contextTokens: 131072, maxOutputTokens: 65536, source, checkedOn: "2026-12-20" });
    } else {
      assert.equal(m.pricing, null, m.key);
      assert.equal(m.capabilities, null, m.key);
    }
    assert.equal(m.key, `${m.provider}:${m.modelId}`);
  }
  assert.equal(MODELS.filter((m) => m.provider === "anthropic" || m.provider === "xai").length, 0);
  assert.equal(new Set(MODELS.map((m) => m.key)).size, MODELS.length, "keys are unique");
});

test("registry: Groq is dev-only; OpenAI models are unverified; gpt-6-luna is listed but unassigned", () => {
  assert.equal(findModel(DEFAULT_MODELS.groq).devOnly, true);
  assert.equal(findModel("openai:gpt-5.4-nano").status, "unverified");
  const luna = findModel("openai:gpt-6-luna");
  assert.equal(luna.status, "unverified");
  assert.ok(!Object.values(DEFAULT_MODELS).includes(luna.key));
});

test("groq gate: allowed only on the allowlisted dev project and the demo emulator", () => {
  assert.deepEqual([...GROQ_ALLOWED_PROJECTS], ["myai-fc5fa"]);
  assert.equal(groqAllowed(DEV), true);
  assert.equal(groqAllowed(EMU), true);
  assert.equal(groqAllowed(PROD), false);
  assert.equal(groqAllowed({}), false, "unknown project is denied");
  assert.equal(groqAllowed({ GCLOUD_PROJECT: "some-other-project" }), false);
  // The emulator flag does not open Groq on a real non-allowlisted project.
  assert.equal(groqAllowed({ GCLOUD_PROJECT: "myai-prod", FUNCTIONS_EMULATOR: "true" }), false);
  assert.equal(isLocalEmulator({ GCLOUD_PROJECT: "myai-prod", FUNCTIONS_EMULATOR: "true" }), false);
});

test("runtimeProject reads GCLOUD_PROJECT, then FIREBASE_CONFIG", () => {
  assert.equal(runtimeProject({ GCLOUD_PROJECT: "a" }), "a");
  assert.equal(runtimeProject({ FIREBASE_CONFIG: JSON.stringify({ projectId: "b" }) }), "b");
  assert.equal(runtimeProject({ FIREBASE_CONFIG: "not json" }), null);
  assert.equal(runtimeProject({}), null);
  assert.equal(groqAllowed({ FIREBASE_CONFIG: JSON.stringify({ projectId: "myai-prod" }) }), false);
});

test("default route: Groq on dev and emulator, no unverified production default", () => {
  for (const env of [DEV, EMU]) {
    const { route } = resolveRoute(null, KEYS, env);
    assert.equal(route.provider, "groq");
    assert.equal(route.modelId, "openai/gpt-oss-120b");
    assert.equal(route.apiKey, "gsk_test");
    assert.equal(route.source, "default");
  }
  const result = resolveRoute(null, KEYS, PROD);
  assert.equal(result.route, undefined);
  assert.equal(result.error.reason, "not_configured");
  assert.ok(!JSON.stringify(result).includes(KEYS.openai));
});

test("default route: reject unverified OpenAI when the Groq key is empty or the placeholder; error when nothing is usable", () => {
  for (const groq of [undefined, "", "  ", UNSET_SECRET]) {
    assert.equal(resolveRoute(null, { groq, openai: "sk-test" }, DEV).error.reason, "not_configured");
  }
  assert.deepEqual(resolveRoute(null, { groq: "gsk_test", openai: UNSET_SECRET }, PROD).error.reason, "not_configured");
  assert.deepEqual(resolveRoute(null, {}, DEV).error.reason, "not_configured");
});

test("assignments: only verified models; a bad assignment is an error, never a fallback", () => {
  const cases = [
    ["openai:gpt-6-luna", KEYS, PROD, /unverified/],
    ["openai:gpt-5.4-nano", KEYS, PROD, /unverified/],
    ["anthropic:anything", { ...KEYS, anthropic: "k" }, PROD, /not in the model registry/],
    [DEFAULT_MODELS.groq, KEYS, PROD, /development-only/],
    [DEFAULT_MODELS.groq, { openai: "sk-test" }, DEV, /no groq key/],
  ];
  for (const [assignment, keys, env, detail] of cases) {
    const r = resolveRoute(assignment, keys, env);
    assert.equal(r.route, undefined, assignment);
    assert.equal(r.error.reason, "assignment_invalid");
    assert.equal(r.error.assignment, assignment);
    assert.match(r.error.detail, detail);
  }
  const ok = resolveRoute(DEFAULT_MODELS.groq, KEYS, DEV);
  assert.equal(ok.route.source, "assignment");
  assert.equal(ok.route.provider, "groq");
});

test("adapterFor returns the named provider's adapter", () => {
  for (const p of ["openai", "groq", "anthropic", "xai"]) assert.equal(adapterFor(p, "k").name, p);
});

// ---- Stage 6: mock provider ----
import { MOCK_MODEL, mockEnabled } from "../lib/ai/registry.js";
import { createMockAdapter } from "../lib/ai/providers/mock.js";
import { ProviderHttpError, ProviderStreamError } from "../lib/ai/types.js";

const MOCK_ENV = { ...EMU, AI_PROVIDER_OVERRIDE: "mock" };

test("mock: only in the demo emulator with the override set", () => {
  assert.equal(mockEnabled(MOCK_ENV), true);
  assert.equal(mockEnabled(EMU), false, "override not set");
  assert.equal(mockEnabled({ ...DEV, AI_PROVIDER_OVERRIDE: "mock" }), false);
  assert.equal(mockEnabled({ ...DEV, FUNCTIONS_EMULATOR: "true", AI_PROVIDER_OVERRIDE: "mock" }), false, "emulator on a real project");
  assert.equal(mockEnabled({ ...PROD, AI_PROVIDER_OVERRIDE: "mock" }), false);
  assert.equal(findModel(MOCK_MODEL.key), null, "the mock cannot be assigned");

  const { route } = resolveRoute(null, {}, MOCK_ENV);
  assert.equal(route.provider, "mock");
  assert.equal(route.modelId, "mock");
  assert.equal(route.source, "mock");
  assert.equal(resolveRoute(null, KEYS, { ...PROD, AI_PROVIDER_OVERRIDE: "mock" }).error.reason, "not_configured");
  assert.equal(adapterFor("mock", "").name, "mock");
});

const mockReq = (question) => ({
  model: "mock",
  system: "S",
  messages: [{ role: "user", content: question }],
  maxOutputTokens: 100,
  signal: AbortSignal.timeout(5000),
});
async function run(question) {
  const out = [];
  for await (const e of createMockAdapter().stream(mockReq(question))) out.push(e);
  return out;
}
const textOf = (events) => events.filter((e) => e.type === "text").map((e) => e.text).join("");

test("mock: a normal answer is labelled [MOCK] and finishes with stop", async () => {
  const events = await run("Hello there");
  assert.ok(textOf(events).startsWith("[MOCK] "));
  assert.match(textOf(events), /Hello there/);
  assert.deepEqual(events.at(-1), { type: "finish", reason: "stop" });
});

test("mock: tags rehearse each outcome", async () => {
  assert.deepEqual(await run("x #mock-refusal"), [{ type: "finish", reason: "refusal", refusalCategory: "mock" }]);
  const partial = await run("x #mock-refusal-partial");
  assert.ok(textOf(partial).startsWith("[MOCK]"));
  assert.deepEqual(partial.at(-1), { type: "finish", reason: "refusal", refusalCategory: "mock" });
  assert.deepEqual(await run("#mock-empty"), [{ type: "finish", reason: "stop" }]);
  assert.deepEqual((await run("#mock-length")).at(-1), { type: "finish", reason: "length" });
  await assert.rejects(run("#mock-http-429"), (e) => e instanceof ProviderHttpError && e.status === 429);
  await assert.rejects(run("#mock-http-401"), (e) => e instanceof ProviderHttpError && e.status === 401);
  const seen = [];
  await assert.rejects(
    (async () => { for await (const e of createMockAdapter().stream(mockReq("#mock-cut"))) seen.push(e); })(),
    (e) => e instanceof ProviderStreamError,
  );
  assert.ok(textOf(seen).startsWith("[MOCK]"));
});

import { attestationRequired } from "../lib/core/firebase.js";
import { PERSONA_IDS, systemPrompt } from "../lib/assistant/personas.js";

test("attestation defaults closed outside demo emulators and persona prompts isolate profile strings", () => {
  assert.equal(attestationRequired(EMU), false);
  assert.equal(attestationRequired(PROD), true);
  assert.equal(attestationRequired({ ...PROD, FUNCTIONS_EMULATOR: "true" }), true);
  assert.equal(attestationRequired({ ...PROD, APP_CHECK_MODE: "monitor" }), false);
  assert.equal(attestationRequired({ ...PROD, APP_CHECK_MODE: "invalid" }), true);
  const prompts = PERSONA_IDS.map(id => systemPrompt(id, "untrusted-display-name"));
  assert.equal(new Set(prompts).size, 3);
  for (const prompt of prompts) assert.ok(!prompt.includes("untrusted-display-name"));
});

test("staged attestation validates rollout configuration and selects enrolled endpoints", async () => {
  const { enforceFor } = await import("../lib/core/firebase.js");
  const env = { ...PROD, APP_CHECK_MODE: "monitor", APP_CHECK_ENFORCE_ENDPOINTS: "issueChatRequest,askAssistant" };
  assert.equal(enforceFor("askAssistant", env), true);
  assert.equal(enforceFor("bootstrapAccount", env), false);
  assert.throws(() => enforceFor("askAssistant", { ...env, APP_CHECK_MODE: "monitr" }));
  assert.throws(() => enforceFor("askAssistant", { ...env, APP_CHECK_ENFORCE_ENDPOINTS: "wrong-name" }));
});
