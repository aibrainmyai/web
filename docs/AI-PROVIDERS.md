# AI providers and Phase 1.1 admission

How `askAssistant` chooses a provider and model, what it records, and how to change or deploy it safely.
Status labels used below: **Implemented** (code and automated tests), **Mock-tested** (exercised end to end against the local mock only), **Live-tested** (answered by the real provider through this code).

## Summary

| Provider | API | Status | Models in the registry |
|---|---|---|---|
| OpenAI | Chat Completions, streamed | Implemented, not live-tested in Milestone 2 | `gpt-5.4-nano` (unverified production candidate), `gpt-6-luna` (unverified, unassigned) |
| Groq | OpenAI-compatible Chat Completions, streamed | Implemented; live-tested on the emulator 13 Dec 2026 | `openai/gpt-oss-120b` (verified, **development only**; priced from Groq's model card, 20 Dec 2026) |
| Anthropic | Messages API via `@anthropic-ai/sdk` 1.20.0, streamed | Implemented, unit-tested with a fake client; no live call | none |
| xAI | Responses API, `store: false`, **not streamed** | Implemented, unit-tested with a fake transport; no live call | none |
| Mock | local, no network | Implemented, mock-tested end to end | `mock` (emulator only) |

Phase 1 blocks unverified routes, including the current production candidate. Before qualification record account entitlement, exact model, API, dated rates, token limits and sanitized streaming, usage and persistence results from an approved capped smoke test. Persona assignments are on hold.

## Code map (`apps/functions/src`)

| File | Role |
|---|---|
| `ai/types.ts` | Provider-neutral request, stream events (`text`, `usage`, `finish`) and typed errors |
| `ai/providers/openaiCompatible.ts` | Shared streaming client for OpenAI and Groq |
| `ai/providers/openai.ts`, `groq.ts`, `anthropic.ts`, `xai.ts`, `mock.ts` | One adapter per provider |
| `ai/providers/index.ts` | `adapterFor(provider, key)` |
| `ai/registry.ts` | Model list, Groq allowlist, mock gate, `resolveRoute` |
| `ai/errors.ts` | Failure kinds and user messages; refusal message |
| `ai/secrets.ts` | Secret declarations shared by the callables |
| `ai/modelInfo.ts`, `callable/getAssistantModels.ts` | Read-only model information for Settings |
| `core/repositories/aiConfig.ts` | `ai_config/assignments` |
| `core/repositories/usage.ts` | Daily usage per model, cost `null` unless priced |
| `core/repositories/providerHealth.ts` | Daily health counters per model |

## Rules the code enforces

**No fallback.** The route is chosen once, before the call. A failed call fails with that provider's error; it is never retried on another model or provider. The only user-driven switch is the Milestone 1 "Ask Hang Tuah" button, which the user presses.

**Registry.** A model has `status` (`unverified`, `verified`, `disabled`), `devOnly`, and `pricing` and `capabilities` that stay `null` until checked against the provider's own documentation and account. `null` means unknown, never zero. Anthropic and xAI have adapters but no model ids: none has been tested with a real account.

**Groq is development-only, enforced on the server.** `groqAllowed()` is true only when the runtime project (`GCLOUD_PROJECT`, else `FIREBASE_CONFIG.projectId`) is in `GROQ_ALLOWED_PROJECTS` (`["myai-fc5fa"]`), or in the emulator on a `demo-` project. On `myai-prod` or any unknown project Groq is skipped even if `GROQ_API_KEY` holds a key. Setting `FUNCTIONS_EMULATOR=true` on a real project does not open it.

**Assignments (on hold).** `ai_config/assignments` holds `{ personas: { "hang-tuah": null, "hang-jebat": null, "hang-lekir": null } }`. `null` or a missing document means the default route: Groq where allowed and keyed, otherwise a verified OpenAI default, otherwise "not configured". A non-null value must be a registry key (`"<provider>:<model id>"`) of a **verified** model that may run on this project and has a key; anything else makes that persona's questions fail with "This assistant's model is not available on the server right now." It never falls back to the default. The document is server-only (Firestore rules) and cached for up to 60 seconds per instance.

**Refusals.** When a provider ends with a refusal (Anthropic `stop_reason: "refusal"`; the mock's `#mock-refusal`), askAssistant:
- saves the assistant message with `status: "refused"`, empty `content` and `refusalCategory`;
- throws `failed-precondition` "Declined by the AI provider's safety policy." with `details.outcome = "refused"`, `details.refusalCategory`, and **no** `offer`;
- keeps the daily chat counted (the provider processed the request) and does not keep text streamed before the refusal.

The web app shows "Declined by the AI provider's safety policy." in the reply, also when the conversation is reopened. Refused messages are left out of the history sent to the model.

**Failures.** `ai/errors.ts` maps errors to `auth`, `model_unavailable`, `rate_limit`, `provider_error`, `bad_request`, `timeout`, `network`, `stream`, `unknown`; askAssistant adds `empty`, `not_configured`, `assignment_invalid`. The kind is sent as `details.kind`. Only the HTTP status and the provider's error code or type are kept; provider error text can echo the user's message and is never logged or stored. Messages keep the Milestone 1 wording, refunds and partial-answer handling.

**Usage and cost.** Each provider call, failed or not, adds to `usage_records/{uid}_{yyyymmdd}`: day totals `tokensIn`/`tokensOut`, and `byModel.<provider__model>` with `requests`, tokens and `costUsd`. With no verified pricing `costUsd` is `null`, and the day's `costUsd` becomes `null` once any unpriced usage is recorded; it never turns back into a number. Records created before Milestone 2 hold `costUsd: 0` because cost was never computed; they are not rewritten.

**Health.** `provider_health/{yyyymmdd}_{provider__model}` (server-only) counts `requests`, `ok`, `refused`, `empty`, `failed`, `partial`, `failures.<kind>`, `lastFailureKind`, `lastFailureStatus`, `durationMsTotal`. No user ids, no text.

**Model visibility.** `getAssistantModels` returns, per persona, the provider and model `resolveRoute` would use now, `status`, `devOnly`, `mock`, and whether the plan allows it. It never returns keys, pricing or a rejected assignment's model id. Settings shows it read-only with the labels Unverified, Development only and Mock.

## Secrets and deployment

Declared now: `OPENAI_API_KEY`, `GROQ_API_KEY` (both on `askAssistant` and `getAssistantModels`). Both must exist on the target project before `firebase deploy --only functions`, as in Milestone 1. Verify, do not create:

```bash
pnpm exec firebase functions:secrets:access OPENAI_API_KEY --project dev
pnpm exec firebase functions:secrets:access GROQ_API_KEY --project dev
```

On production, `GROQ_API_KEY` should hold `not-configured`; Groq is refused there regardless.

Not declared: `ANTHROPIC_API_KEY`, `XAI_API_KEY`. Declaring a secret makes every deploy require it, so they are added to `ai/secrets.ts` (and `providerKeys()`) together with the first verified Anthropic or xAI model, and created with a real key before that deploy. No placeholder secrets.

Before any deploy, also:
1. Rotate the Groq key that was exposed during development (console.groq.com/keys), then update `GROQ_API_KEY` on `myai-fc5fa` and in `apps/functions/.secret.local`.
2. Deploy the new Firestore rules with the functions (`ai_config` and `provider_health` are closed; the catch-all already closed them, so this only makes it explicit).
3. Expect two new Firestore writes per question (usage per model and health) and one cached read of `ai_config/assignments`.

**Rollback.** Follow the release compatibility matrix in FIREBASE-SETUP.md.

## Changing a model

1. Verify against the provider's own documentation **and** a live call with a real key on `myai-fc5fa` or the emulator.
2. Add or update the registry entry: `status: "verified"`, `verification` (what, when, how), pricing and capabilities only if confirmed, with source and date.
3. Add the model id to the plans' `allowedModels`.
4. Only then set a persona in `ai_config/assignments` (when assignments are no longer on hold), and watch `provider_health` for that model.

OpenAI's deprecations page (checked 14 Dec 2026) lists `gpt-5.4-nano` for shutdown on 1 Apr 2027 with `gpt-6-luna` as replacement, and `gpt-5-nano` as already shut down (11 Dec 2026). `gpt-6-luna` needs a live test before it can replace the production default. Its listed prices were inconsistent between two OpenAI pages, so none is recorded.

## Local testing

- **Mock provider:** add `AI_PROVIDER_OVERRIDE=mock` to `apps/functions/.env.local` (git-ignored) and restart `pnpm emulators` on the `demo-myai` project, then reseed with `pnpm --filter @myai/functions seed --emulator --overwrite` so the plans allow `mock`. Every answer starts with `[MOCK]`. Tags in the question rehearse outcomes: `#mock-refusal`, `#mock-refusal-partial`, `#mock-http-429`, `#mock-http-401`, `#mock-cut`, `#mock-empty`, `#mock-length`, `#mock-slow`. The override is ignored outside the `demo-` emulator.
- **Unit tests:** `pnpm --filter @myai/functions test` (no network; fake transports and a fake Anthropic client).
- **End to end:** `pnpm --filter @myai/functions test:emulator` starts its own emulators (project `demo-myai-e2e`, ports 15001/18080/19099) with the mock and runs `test/emulator/askAssistant.test.mjs`. Needs Java 21+. The command uses a POSIX `VAR=value` prefix, so run it from a POSIX shell.
- **Rules:** `pnpm test:rules`.

## Known limits

- xAI answers arrive in one piece: its streaming event format is not documented, so the adapter makes one non-streamed request. On an xAI HTTP error only the status is kept (the error body format is not documented).
- Anthropic: `max_tokens` is the shared 8192; on models where thinking is on by default it counts against that limit. Untested until a model is verified.
- No provider was called live during Milestone 2 work; the mock and fakes cover the code paths.
- The emulator end-to-end test cannot exercise assignments, because the mock override takes precedence; assignment validation is covered by unit tests.

## Phase 1 spending and recovery

Every real route requires verified pricing and capabilities. Only qualified compatible Chat Completions routes have a cost bound. The only priced model is the development route `groq:openai/gpt-oss-120b`: $0.33 input, $0.17 cached input, $0.71 output per million tokens, 131,072 context and 65,536 max output tokens, as printed on [Groq's model card](https://console.groq.com/docs/model/openai/gpt-oss-120b) on 20 Dec 2026. Its worst-case hold is about $0.049 per request (full context in, 8,192 out). Groq's usage report gives no cached-token count, so every input token is billed at the full input price; a reported count is used, and an invalid one leaves the cost unknown. Every OpenAI rate remains unavailable. The server-only spending/service record holds enabled, ceiling, spent, held, perMinute and maxConcurrent. Amounts use integer nano-USD, and the cumulative ceiling includes unresolved liabilities from prior days. Set enabled false to stop further paid admission. Never reset held or spent for a date change. No production figures have been selected.

Each intentional generation gets a server-issued request ID. The 24-hour admission/replay window uses server time. Unknown and expired identities fail closed. Retain dispatching operations through recovery and exclude them from automated purges. Only a new user action may start another attempt. For uncertain charges reconcile provider_charges by operation ID with approved provider records using the admin-only reconcileCharge helper. The original daily ledger retains the uncertainty of the contemporaneous measurement. Do not use a missing usage report as evidence of zero cost.


A turn that fails before its dispatch claim is refunded immediately by the handler. The worker refunds a reserved turn with no dispatch claim after the recovery deadline when the handler could not. A failed or slow draft write never ends a reply. Terminal writes are attempted up to three times without calling the provider again. A dispatching turn with missing terminal evidence keeps its potential provider charge. An original measurement stays on the operation and charge record. Verified reconciliation records a separate adjustment, updates aggregate exposure and updates reconciled_provider_days. Use a non-personal billing evidence reference. Validate the reference against the provider statement before running the privileged helper.
