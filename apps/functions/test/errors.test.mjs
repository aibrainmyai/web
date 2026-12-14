// Run after `tsc` (pnpm --filter @myai/functions test). Failure classification and user messages.
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyFailure, failureMessage, REFUSED_MESSAGE } from "../lib/ai/errors.js";
import { ProviderHttpError, ProviderNetworkError, ProviderStreamError } from "../lib/ai/types.js";

const http = (status, code = "") => new ProviderHttpError("openai", status, code);

test("HTTP failures map to kinds by status and code", () => {
  assert.deepEqual(classifyFailure(http(401, "invalid_api_key")), { kind: "auth", status: 401, code: "invalid_api_key" });
  assert.equal(classifyFailure(http(403)).kind, "auth");
  assert.equal(classifyFailure(http(404)).kind, "model_unavailable");
  assert.equal(classifyFailure(http(400, "model_not_found")).kind, "model_unavailable");
  assert.equal(classifyFailure(http(429)).kind, "rate_limit");
  assert.equal(classifyFailure(http(529, "overloaded_error")).kind, "provider_error");
  assert.equal(classifyFailure(http(400, "invalid_request_error")).kind, "bad_request");
});

test("non-HTTP failures", () => {
  assert.deepEqual(classifyFailure(new ProviderStreamError("anthropic", "overloaded_error")), { kind: "stream", code: "overloaded_error" });
  assert.deepEqual(classifyFailure(new ProviderNetworkError("xai")), { kind: "network" });
  assert.deepEqual(classifyFailure(Object.assign(new Error("t"), { name: "TimeoutError" })), { kind: "timeout" });
  assert.deepEqual(classifyFailure(new Error("x")), { kind: "unknown" });
  assert.deepEqual(classifyFailure(null), { kind: "unknown" });
});

test("messages keep the Milestone 1 wording and never include provider error text", () => {
  const m = (err) => failureMessage(classifyFailure(err), "gpt-5.4-nano");
  assert.equal(m(http(401, "invalid_api_key")), "The AI service rejected the server's API key (HTTP 401, invalid_api_key).");
  assert.equal(m(http(404)), "The AI service does not offer the model gpt-5.4-nano (HTTP 404).");
  assert.equal(m(http(429)), "The AI service is limiting requests right now (HTTP 429). Please try again shortly.");
  assert.equal(m(http(500)), "The AI service had an internal problem (HTTP 500). Please try again.");
  assert.equal(m(http(400)), "The AI service refused the request (HTTP 400).");
  assert.equal(m(Object.assign(new Error(), { name: "TimeoutError" })), "The AI service did not answer in time. Please try again.");
  assert.equal(m(new ProviderNetworkError("openai")), "The AI service did not respond. Please try again.");
  assert.equal(REFUSED_MESSAGE, "Declined by the AI provider's safety policy.");
});
