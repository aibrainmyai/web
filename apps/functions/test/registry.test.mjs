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
  for (const m of MODELS) {
    assert.equal(m.pricing, null, m.key);
    assert.equal(m.capabilities, null, m.key);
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

test("default route: Groq on dev and emulator, OpenAI in production even with a Groq key", () => {
  for (const env of [DEV, EMU]) {
    const { route } = resolveRoute(null, KEYS, env);
    assert.equal(route.provider, "groq");
    assert.equal(route.modelId, "openai/gpt-oss-120b");
    assert.equal(route.apiKey, "gsk_test");
    assert.equal(route.source, "default");
  }
  const { route } = resolveRoute(null, KEYS, PROD);
  assert.equal(route.provider, "openai");
  assert.equal(route.modelId, "gpt-5.4-nano");
  assert.equal(route.apiKey, "sk-test");
});

test("default route: OpenAI when the Groq key is empty or the placeholder; error when nothing is usable", () => {
  for (const groq of [undefined, "", "  ", UNSET_SECRET]) {
    assert.equal(resolveRoute(null, { groq, openai: "sk-test" }, DEV).route.provider, "openai");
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
