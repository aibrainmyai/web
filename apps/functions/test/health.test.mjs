// Run after `tsc` (pnpm --filter @myai/functions test). Provider health counter documents.
import { test } from "node:test";
import assert from "node:assert/strict";
import { FieldValue } from "firebase-admin/firestore";
import { healthUpdate } from "../lib/core/repositories/providerHealth.js";
import { findModel, MOCK_MODEL } from "../lib/ai/registry.js";

const when = new Date("2026-12-14T03:00:00Z"); // 11:00 in Kuala Lumpur
const groq = findModel("groq:openai/gpt-oss-120b");

test("one document per day and model, Malaysia day", () => {
  const { id, data } = healthUpdate(groq, { result: "ok" }, 1234.4, when);
  assert.equal(id, "20261214_groq__openai_gpt-oss-120b");
  assert.equal(data.day, "20261214");
  assert.equal(healthUpdate(MOCK_MODEL, { result: "ok" }, 0, new Date("2026-12-14T16:30:00Z")).id, "20261215_mock__mock");
});

test("outcomes increment their own counter", () => {
  for (const result of ["ok", "refused", "empty"]) {
    const { data } = healthUpdate(groq, { result }, 10, when);
    assert.ok(data[result] instanceof FieldValue, result);
    assert.equal(data.failed, undefined);
  }
  const { data } = healthUpdate(groq, { result: "failed", kind: "rate_limit", status: 429, afterText: false }, 10, when);
  assert.ok(data.failed instanceof FieldValue);
  assert.deepEqual(Object.keys(data.failures), ["rate_limit"]);
  assert.equal(data.lastFailureKind, "rate_limit");
  assert.equal(data.lastFailureStatus, 429);
  assert.equal(data.partial, undefined);
  assert.ok(healthUpdate(groq, { result: "failed", kind: "stream", afterText: true }, 10, when).data.partial instanceof FieldValue);
});

test("no user id or text fields are ever written", () => {
  const allowed = new Set(["day", "provider", "modelId", "requests", "durationMsTotal", "updatedAt", "ok", "refused", "empty",
    "failed", "failures", "lastFailureKind", "lastFailureStatus", "lastFailureAt", "partial"]);
  for (const outcome of [{ result: "ok" }, { result: "failed", kind: "auth", status: 401, afterText: true }]) {
    for (const k of Object.keys(healthUpdate(groq, outcome, 1, when).data)) assert.ok(allowed.has(k), k);
  }
});
