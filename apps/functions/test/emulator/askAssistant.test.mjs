// End-to-end: the real askAssistant and getAssistantModels functions in the Firebase emulator, answered by the
// local mock provider (no network, no API key used). Run with `pnpm --filter @myai/functions test:emulator`
// after building; it starts its own emulators on separate ports (test/emulator/firebase.json) with project
// demo-myai-e2e and AI_PROVIDER_OVERRIDE=mock, so a running development emulator and its data are untouched.
import { before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { initializeApp as initAdmin } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { initializeApp } from "firebase/app";
import { connectAuthEmulator, createUserWithEmailAndPassword, getAuth } from "firebase/auth";
import { connectFunctionsEmulator, getFunctions, httpsCallable } from "firebase/functions";

const PROJECT = "demo-myai-e2e";
assert.equal(process.env.GCLOUD_PROJECT ?? PROJECT, PROJECT, "run through firebase emulators:exec --project demo-myai-e2e");
assert.ok(process.env.FIRESTORE_EMULATOR_HOST, "FIRESTORE_EMULATOR_HOST must point at the emulator");

assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^(127.0.0.1|localhost):18080$/);
process.env.FUNCTIONS_EMULATOR = "true";
process.env.GCLOUD_PROJECT = PROJECT;
const admin = getFirestore(initAdmin({ projectId: PROJECT }));
const app = initializeApp({ apiKey: "demo-key", projectId: PROJECT, authDomain: `${PROJECT}.firebaseapp.com` });
const auth = getAuth(app);
connectAuthEmulator(auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST ?? "127.0.0.1:19099"}`, { disableWarnings: true });
const functions = getFunctions(app, "asia-southeast1");
const [fnHost, fnPort] = (process.env.FUNCTIONS_EMULATOR_HOST ?? "127.0.0.1:15001").replace(/^https?:\/\//, "").split(":");
connectFunctionsEmulator(functions, fnHost, Number(fnPort));

let uid;
const ask = httpsCallable(functions, "askAssistant", { timeout: 60_000 });

/** Streams one question; returns the chunks, the result or the error. */
async function askStream(data) {
  const chunks = [];
  const requestId = data.requestId ?? (await httpsCallable(functions, "issueChatRequest")({})).data.requestId;
  const res = await ask.stream({ ...data, requestId });
  res.data.catch(() => {});
  try {
    for await (const c of res.stream) chunks.push(c);
    return { chunks, result: await res.data };
  } catch (error) {
    return { chunks, error };
  }
}

const dayKey = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit" })
    .format(new Date())
    .replaceAll("-", "");
const usage = async () => (await admin.doc(`usage_records/${uid}_${dayKey()}`).get()).data();
const health = async () => (await admin.doc(`provider_health/${dayKey()}_mock__mock`).get()).data() ?? {};
const messages = async (cid) =>
  (await admin.collection(`users/${uid}/conversations/${cid}/messages`).orderBy("createdAt").get()).docs.map((d) => ({ id: d.id, ...d.data() }));

before(async () => {
  const plan = { name: "Free", dailyLimits: { chats: 20 }, allowedModels: ["gpt-5.4-nano", "mock"] };
  await admin.doc("plans/free").set(plan);
  await admin.doc("ai_config/assignments").set({ personas: { "hang-tuah": null, "hang-jebat": null, "hang-lekir": null } });
  const cred = await createUserWithEmailAndPassword(auth, `e2e-${Date.now()}@example.com`, "e2e-password-1");
  uid = cred.user.uid;
});

describe("askAssistant with the mock provider", () => {
  let conversationId;
  it("requires a current server receipt before admission", async () => {
    const accept = httpsCallable(functions, "acceptConsent");
    await admin.doc(`users/${uid}/consents/terms-2026-11`).set({ version: "2026-11" });
    assert.equal((await askStream({ question: "hello", requestId: "A".repeat(20) })).error.details.kind, "consent_required");
    assert.equal(await usage(), undefined);
    await assert.rejects(accept({ version: "old", accepted: true }));
    await Promise.all([1, 2].map(() => accept({ version: "demo-v1", accepted: true })));
  });

  it("getAssistantModels shows the mock for every persona, read-only", async () => {
    const { data } = await httpsCallable(functions, "getAssistantModels")({});
    assert.deepEqual(data.models.map((m) => m.persona), ["hang-tuah", "hang-jebat", "hang-lekir"]);
    for (const m of data.models) {
      assert.equal(m.provider, "mock");
      assert.equal(m.mock, true);
      assert.equal(m.available, true);
      assert.equal(m.problem, null);
    }
    assert.ok(!JSON.stringify(data).match(/gsk_|sk-/), "no key material");
  });

  it("streams a [MOCK] answer and saves the conversation, usage and health", async () => {
    const { chunks, result, error } = await askStream({ question: "What is the capital of Malaysia?" });
    assert.equal(error, undefined);
    assert.equal(chunks[0].type, "meta");
    assert.ok(chunks.filter((c) => c.type === "delta").length > 1, "streamed in pieces");
    assert.ok(result.answer.startsWith("[MOCK] "));
    conversationId = result.conversationId;

    const msgs = await messages(conversationId);
    assert.deepEqual(msgs.map((m) => [m.role, m.status]), [["user", "complete"], ["assistant", "complete"]]);
    assert.equal(msgs[1].modelId, "mock");

    const u = await usage();
    assert.equal(u.chats, 1);
    assert.equal(u.costUsd, null, "no verified pricing: cost unavailable, not 0");
    assert.equal(u.byModel.mock__mock.requests, 1);
    assert.equal(u.byModel.mock__mock.costUsd, null);
    assert.equal((await health()).ok, 1);
  });

  it("a refusal is its own outcome: saved as refused, no text, no offer, chat stays counted", async () => {
    const { chunks, error } = await askStream({ question: "Tell me #mock-refusal-partial", persona: "hang-jebat", conversationId });
    assert.ok(chunks.some((c) => c.type === "delta"), "text streamed before the refusal");
    assert.equal(error.code, "functions/failed-precondition");
    assert.match(error.message, /Declined by the AI provider's safety policy/);
    assert.equal(error.details.outcome, "refused");
    assert.equal(error.details.refusalCategory, "mock");
    assert.equal(error.details.offer, undefined, "no other persona is offered after a refusal");

    const last = (await messages(conversationId)).at(-1);
    assert.equal(last.status, "refused");
    assert.equal(last.content, "", "text before the refusal is not kept");
    assert.equal(last.refusalCategory, "mock");
    assert.equal((await usage()).chats, 2);
    assert.equal((await health()).refused, 1);
  });

  it("a failure before any text refunds the chat and offers Hang Tuah (not after a Hang Tuah failure)", async () => {
    const jebat = await askStream({ question: "#mock-http-429", persona: "hang-jebat", conversationId });
    assert.equal(jebat.error.code, "functions/unavailable");
    assert.equal(jebat.error.details.kind, "rate_limit");
    assert.equal(jebat.error.details.upstreamStatus, 429);
    assert.equal(jebat.error.details.offer, "hang-tuah");
    assert.equal((await usage()).chats, 2, "refunded");

    const tuah = await askStream({ question: "#mock-http-401", conversationId });
    assert.equal(tuah.error.details.kind, "auth");
    assert.equal(tuah.error.details.offer, undefined);
    assert.equal((await health()).failures.rate_limit, 1);
  });

  it("a stream that breaks after text keeps the partial answer as error; retryOf answers a saved question", async () => {
    const cut = await askStream({ question: "Explain #mock-cut", persona: "hang-lekir", conversationId });
    assert.equal(cut.error.details.partial, true);
    const saved = (await messages(conversationId)).at(-1);
    assert.equal(saved.status, "error");
    assert.ok(saved.content.startsWith("[MOCK]"));
    assert.equal((await usage()).chats, 3, "a partial answer stays counted");

    // retryOf re-sends a saved question (here the first one; a retried #mock-cut would be cut again).
    const all = await messages(conversationId);
    const first = all.find((m) => m.role === "user");
    const retry = await askStream({ question: "ignored on retry", conversationId, retryOf: first.id });
    assert.equal(retry.error, undefined);
    assert.match(retry.result.answer, /received 1 message/, "later replies are excluded");
    assert.match(retry.result.answer, /capital of Malaysia/, "the saved question was answered, not the new text");
    const after = await messages(conversationId);
    assert.equal(after.length, all.length + 1, "only the answer was added; the question was not saved twice");
    assert.equal(after.at(-1).parentId, first.id);
  });
});

it("rejects unknown or expired identities and admits concurrent submissions only once", async () => {
  const issue = async () => (await httpsCallable(functions, "issueChatRequest")({})).data.requestId;
  const expired = await issue();
  await admin.doc(`users/${uid}/operations/${expired}`).update({ expiresAt: new Date(0) });
  const before = (await usage()).chats;
  for (const requestId of [expired, "X".repeat(20)]) {
    assert.equal((await askStream({ requestId, question: "test" })).error.code, "functions/failed-precondition");
  }
  const requestId = await issue();
  await Promise.all([1,2].map(() => askStream({ requestId, question: "test" })));
  assert.equal((await usage()).chats, before + 1);
  assert.equal((await askStream({ requestId, question: "changed" })).error.code, "functions/already-exists");
});

it("replays committed answers and never duplicates terminal writes", async () => {
  const { data } = await httpsCallable(functions, "issueChatRequest")({});
  const ask = () => askStream({ ...data, question: "once" });
  const first = await ask();
  assert.ok(first.result.answer);
  const count = (await usage()).chats;
  assert.deepEqual((await ask()).result, first.result);
  assert.equal((await usage()).chats, count);
  assert.equal((await messages(first.result.conversationId)).length, 2);
});

it("counts a length-capped answer as partial and excludes it from normal complete replies", async () => {
  const before = (await usage()).chats;
  const { error } = await askStream({ question: "#mock-length" });
  assert.equal(error.details.partial, true);
  assert.equal((await messages(error.details.conversationId)).at(-1).status, "error");
  assert.equal((await usage()).chats, before + 1);
});

it("recovers a lost dispatch once against its original Malaysia day", async () => {
  const { settle } = await import("../../lib/core/repositories/operations.js");
  const { dayKey } = await import("../../lib/core/repositories/usage.js");
  const day = dayKey(new Date("2025-12-31T15:59:59.999Z"));
  assert.equal(day, "20251231");
  assert.equal(dayKey(new Date("2025-12-31T16:00:00Z")), "20260101");
  const ref = admin.doc(`users/${uid}/operations/interrupted`);
  const daily = admin.doc(`usage_records/${uid}_${day}`);
  await daily.set({ uid, chats: 1 });
  await ref.set({ uid, day, state: "dispatching", recoverAt: new Date(0), draft: "unconfirmed",
    conversationId: "lost", userMessageId: "lost", model: { key: "mock:mock", modelId: "mock", provider: "mock", pricing: null } });
  const { db } = await import("../../lib/core/firebase.js");
  const target = db.doc(ref.path);
  const results = await Promise.all([settle(target), settle(target)]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal((await daily.get()).get("chats"), 0);
  assert.equal((await ref.get()).get("draft"), undefined);
  assert.equal((await admin.doc(`usage_records/${uid}_20260101`).get()).exists, false);
});

it("serializes paid holds across accounts, preserves uncertain costs and reconciles once", async () => {
  const { db } = await import("../../lib/core/firebase.js");
  const { prepareHold, reconcileCharge, settleHold } = await import("../../lib/core/repositories/budget.js");
  const service = db.doc("spending/service");
  const model = { provider: "openai", capabilities: { contextTokens: 10000, maxOutputTokens: 8192 },
    pricing: { inputPerMTok: 1, outputPerMTok: 1, source: "fixture", checkedOn: "fixture" } };
  const reserve = name => db.runTransaction(async tx => {
    const budget = await prepareHold(tx, name, model, new Date());
    budget.apply();
    return name;
  });
  await assert.rejects(reserve("free"));
  await service.set({ enabled: true, ceiling: 18192000, spent: 0, held: 0, maxConcurrent: 1, perMinute: 3 });
  const results = await Promise.allSettled(["free","pro","other"].map(reserve));
  const winners = results.filter(x => x.status === "fulfilled");
  assert.equal(winners.length, 1);
  const owner = winners[0].value;
  await db.runTransaction(async tx => settleHold(tx, owner, "uncertain", 18192000, null, "fixture", "20251231"));
  assert.equal((await db.doc(`users/${owner}/controls/paid`).get()).get("active"), 0);
  await assert.rejects(reserve("next"));
  await Promise.all([reconcileCharge("uncertain", 1200), reconcileCharge("uncertain", 1200)]);
  assert.equal((await service.get()).get("held"), 0);
  assert.equal((await service.get()).get("spent"), 1200);
  await service.update({ enabled: false, ceiling: 99999999 });
  await assert.rejects(reserve("next"));
});

it("distinguishes known daily cost from missing provider usage", async () => {
  const { usageRepo } = await import("../../lib/core/repositories/usage.js");
  const { db } = await import("../../lib/core/firebase.js");
  const model = { key: "fixture:test", provider: "fixture", modelId: "test", pricing: { inputPerMTok: 2, outputPerMTok: 1 } };
  const record = db.doc("usage_records/test_20251230");
  const run = async tokensIn => {
    await db.runTransaction(tx => usageRepo.reserve(tx, "test", "20251230", 2));
    await db.runTransaction(tx => usageRepo.recordModelUsage(tx, false, "test", "20251230", model, {tokensIn, tokensOut: 1}));
  };
  await run(1);
  assert.equal((await record.get()).get("costUsd"), 0.000003);
  await run(null);
  const snap = await record.get();
  assert.equal(snap.get("costUsd"), null);
  assert.equal(snap.get("knownNanoUsd"), 3000);
  assert.equal(snap.get("missingUsage"), 1);
});

it("recovers staged evidence after a failed projection and never submits another provider call", async () => {
  const { stageOutcome, settle } = await import("../../lib/core/repositories/operations.js");
  const { db } = await import("../../lib/core/firebase.js");
  const ref = db.doc(`users/${uid}/operations/projection`);
  const conv = db.doc(`users/${uid}/conversations/projection`);
  const daily = db.doc(`usage_records/${uid}_20241231`);
  await daily.set({ uid, chats: 1 });
  await ref.set({ uid, state: "dispatching", recoverAt: new Date(0), day: "20241231", conversationId: conv.id,
    userMessageId: "q", answerId: "reply", persona: "hang-tuah",
    model: { key: "mock:mock", provider: "mock", modelId: "mock", pricing: null } });
  await stageOutcome(ref, { text: "durable", status: "complete", tokensIn: 1, tokensOut: 2 });
  await assert.rejects(settle(ref));
  assert.equal((await daily.get()).get("tokensIn"), undefined);
  await conv.set({ messageCount: 1 });
  assert.equal(await settle(ref), true);
  assert.equal(await settle(ref), false);
  assert.equal((await conv.collection("messages").doc("reply").get()).get("content"), "durable");
  assert.equal((await daily.get()).get("tokensIn"), 1);
});

it("purges only expired identities, preventing replay after cleanup", async () => {
  const { recoverExpired } = await import("../../lib/core/repositories/operations.js");
  const requestId = (await httpsCallable(functions, "issueChatRequest")({})).data.requestId;
  const ref = admin.doc(`users/${uid}/operations/${requestId}`);
  await ref.update({ purgeAt: new Date(0), expiresAt: new Date(0) });
  await recoverExpired();
  assert.equal((await ref.get()).exists, false);
  assert.equal((await askStream({ requestId, question: "expired" })).error.code, "functions/failed-precondition");
});

it("applies paid admission to a free account and settles against the reserved day across year end", async () => {
  const { issueRequest, reserve, operation, settle } = await import("../../lib/core/repositories/operations.js");
  const service = admin.doc("spending/service");
  const model = { key: "openai:fixture", provider: "openai", modelId: "fixture", status: "verified",
    capabilities: { contextTokens: 10000, maxOutputTokens: 8192 },
    pricing: { inputPerMTok: 1, outputPerMTok: 1, source: "fixture", checkedOn: "fixture" } };
  const intent = { question: "synthetic", persona: "hang-tuah" };
  const clock = new Date("2024-12-31T15:59:59.999Z");
  const day = admin.doc(`usage_records/${uid}_20241231`);
  const tomorrow = admin.doc(`usage_records/${uid}_20250101`);
  await tomorrow.set({ uid, chats: 8 });
  const { requestId } = await issueRequest(uid);
  await assert.rejects(reserve(uid, requestId, intent, model, 20, clock), { code: "resource-exhausted" });
  await service.update({ enabled: true, maxConcurrent: 1 });
  await reserve(uid, requestId, intent, model, 20, clock);
  const second = await issueRequest(uid);
  await assert.rejects(reserve(uid, second.requestId, intent, model, 20, clock), { code: "resource-exhausted" });
  const before = (await day.get()).get("chats");
  await (await import("../../lib/core/repositories/operations.js")).claimDispatch(uid, requestId, Date.now() + 60000);
  const op = operation(uid, requestId);
  await op.update({ recoverAt: new Date(0) });
  assert.equal(await settle(op), true);
  assert.equal(await settle(op), false);
  assert.equal((await day.get()).get("chats"), before - 1);
  assert.equal((await tomorrow.get()).get("chats"), 8);
  assert.equal((await service.get()).get("held"), 18192000);
  assert.equal((await admin.doc(`provider_charges/${requestId}`).get()).get("cost"), null);
});

it("fences deletion, drains liabilities and cleans only the requested account", async () => {
  assert.match(process.env.FIREBASE_STORAGE_EMULATOR_HOST, /^(127.0.0.1|localhost):19199$/);
  assert.ok(process.env.FIREBASE_AUTH_EMULATOR_HOST);
  const { getStorage } = await import("firebase-admin/storage");
  const { erase, requestDeletion } = await import("../../lib/core/repositories/deletion.js");
  const { usersRepo } = await import("../../lib/core/repositories/users.js");
  const { checkpoint, settle } = await import("../../lib/core/repositories/operations.js");
  const bucket = getStorage().bucket("demo-myai-e2e.appspot.com");
  const own = bucket.file(`users/${uid}/attachments/old`);
  const other = bucket.file(`users/${uid}2/attachments/old`);
  await Promise.all([own.save("a"), other.save("b")]);
  const orphan = admin.doc(`users/${uid}/knowledge_documents/missing/chunks/1`);
  await orphan.set({ text: "fixture" });
  await admin.doc("reports/fixture").set({ reporterUid: uid });
  const op = admin.doc(`users/${uid}/operations/late`);
  await op.set({ uid, state: "dispatching", recoverAt: new Date(0), day: dayKey(), conversationId: "a",
    userMessageId: "q", model: { key: "mock:mock", provider: "mock", modelId: "mock", pricing: null } });
  await assert.rejects(requestDeletion(uid, 0));
  const now = Math.floor(Date.now() / 1000);
  const first = await requestDeletion(uid, now);
  assert.deepEqual(await requestDeletion(uid, now), first);
  await assert.rejects(usersRepo.createIfMissing(uid, { displayName: "stale", photoURL: null, language: "en" }));
  await assert.rejects(checkpoint(op, "late"));
  await assert.rejects(settle(op, { text: "late", status: "complete", tokensIn: 1, tokensOut: 1 }));
  for (let i = 0; i < 7; i++) await erase(uid);
  assert.equal((await admin.doc(`account_deletions/${uid}`).get()).get("state"), "complete");
  assert.equal((await orphan.get()).exists, false);
  assert.equal((await admin.doc("reports/fixture").get()).exists, false);
  assert.equal((await own.exists())[0], false);
  assert.equal((await other.exists())[0], true);
  await assert.rejects(httpsCallable(functions, "bootstrapAccount")({}));
});

it("rejects a second active turn in the same thread before consuming quota", async () => {
  const { accept } = await import("../../lib/core/repositories/consent.js");
  const { issueRequest, reserve, settle, operation } = await import("../../lib/core/repositories/operations.js");
  const { MOCK_MODEL } = await import("../../lib/ai/registry.js");
  const owner = "thread-order-fixture";
  await accept(owner, "demo-v1");
  const first = await issueRequest(owner);
  const next = await issueRequest(owner);
  const intent = { question: "First", persona: "hang-tuah" };
  const turn = await reserve(owner, first.requestId, intent, MOCK_MODEL, 10);
  const later = { ...intent, question: "Second", conversationId: turn.conversationId };
  await assert.rejects(reserve(owner, next.requestId, later, MOCK_MODEL, 10), { code: "aborted" });
  assert.equal((await admin.doc("usage_records/" + owner + "_" + turn.day).get()).get("chats"), 1);
  await (await import("../../lib/core/repositories/operations.js")).claimDispatch(owner, first.requestId, Date.now() + 60000);
  await settle(operation(owner, first.requestId), { text: "First reply", status: "complete", tokensIn: 1, tokensOut: 2 });
  await reserve(owner, next.requestId, later, MOCK_MODEL, 10);
  assert.equal((await admin.doc("usage_records/" + owner + "_" + turn.day).get()).get("chats"), 2);
});
