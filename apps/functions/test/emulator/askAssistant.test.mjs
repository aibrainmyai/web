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

it("refunds an undispatched paid reservation once and grants one dispatch claim under contention", async () => {
  const { issueRequest, reserve, claimDispatch, operation, settle } = await import("../../lib/core/repositories/operations.js");
  const { accept } = await import("../../lib/core/repositories/consent.js");
  const owner = "reserved-paid-fixture";
  await accept(owner, "demo-v1");
  const model = { key: "openai:fixture", provider: "openai", modelId: "fixture",
    capabilities: { contextTokens: 10000, maxOutputTokens: 8192 },
    pricing: { inputPerMTok: 1, outputPerMTok: 1, checkedOn: "fixture", source: "fixture" } };
  const service = admin.doc("spending/service");
  await service.set({ enabled: true, ceiling: 50000000, spent: 0, held: 0, maxConcurrent: 1, perMinute: 10 });
  const intent = { question: "Synthetic", persona: "hang-tuah" };
  const { requestId } = await issueRequest(owner);
  const { day } = await reserve(owner, requestId, intent, model, 5);
  const unused = operation(owner, requestId);
  await unused.update({ recoverAt: new Date(0) });
  assert.deepEqual(await Promise.all([settle(unused), settle(unused)]).then(results => results.sort()), [false, true]);
  assert.equal((await service.get()).get("held"), 0);
  assert.equal((await service.get()).get("spent"), 0);
  assert.equal((await admin.doc("usage_records/" + owner + "_" + day).get()).get("chats"), 0);
  await assert.rejects(claimDispatch(owner, requestId, Date.now() + 60000));
  const second = await issueRequest(owner);
  await reserve(owner, second.requestId, intent, model, 5);
  let dispatches = 0;
  const send = async () => {
    await claimDispatch(owner, second.requestId, Date.now() + 60000);
    dispatches++;
  };
  await Promise.allSettled([send(), send()]);
  assert.equal(dispatches, 1);
});

it("retries failed deletion jobs without blocking another due account", async () => {
  const { processDeletions } = await import("../../lib/core/repositories/deletion.js");
  const queue = admin.collection("account_deletions");
  const future = new Date(Date.now() + 3600000);
  const batch = admin.batch();
  for (let n = 0; n < 21; n++) batch.set(queue.doc("backlog-" + n), { state: "queued", nextRun: future });
  const failing = queue.doc("x".repeat(129));
  const due = queue.doc("zz-due-fixture");
  batch.set(failing, { state: "queued", nextRun: new Date(0), receipt: "fixture" });
  batch.set(due, { state: "queued", nextRun: new Date(0), receipt: "fixture" });
  await batch.commit();
  await processDeletions();
  assert.equal((await due.get()).get("state"), "complete");
  assert.equal((await failing.get()).get("failures"), 1);
  assert.equal((await queue.doc("backlog-0").get()).get("state"), "queued");
});

it("regenerating a historical answer preserves the current thread preview", async () => {
  const { accept } = await import("../../lib/core/repositories/consent.js");
  const { issueRequest, reserve, settle, claimDispatch, operation } = await import("../../lib/core/repositories/operations.js");
  const { MOCK_MODEL } = await import("../../lib/ai/registry.js");
  const owner = "historical-reply";
  await accept(owner, "demo-v1");
  async function turn(intent, text) {
    const { requestId } = await issueRequest(owner);
    const info = await reserve(owner, requestId, { persona: "hang-tuah", ...intent }, MOCK_MODEL, 10);
    await claimDispatch(owner, requestId, Date.now() + 60000);
    await settle(operation(owner, requestId), { text, status: "complete", tokensIn: 0, tokensOut: 0 });
    return info;
  }
  const first = await turn({ question: "First" }, "one");
  await turn({ question: "Second", conversationId: first.conversationId }, "two");
  await turn({ question: "First", conversationId: first.conversationId, retryOf: first.userMessageId }, "old reply");
  const thread = admin.doc("users/" + owner + "/conversations/" + first.conversationId);
  assert.equal((await thread.get()).get("preview"), "two");
  assert.equal((await thread.collection("messages").where("parentId", "==", first.userMessageId).get()).size, 2);
});

it("counts adapter dispatches through the chat handler with real free and pro plan reads", async () => {
  const { createAskAssistant } = await import("../../lib/callable/askAssistant.js");
  const { accept } = await import("../../lib/core/repositories/consent.js");
  const { issueRequest } = await import("../../lib/core/repositories/operations.js");
  const model = { key: "openai:fixture", provider: "openai", modelId: "fixture",
    capabilities: { contextTokens: 10000, maxOutputTokens: 8192 },
    pricing: { inputPerMTok: 1, outputPerMTok: 1, checkedOn: "fixture", source: "fixture" } };
  const service = admin.doc("spending/service");
  let dispatches = 0;
  const handler = createAskAssistant(() => ({ route: { model, modelId: model.modelId, provider: model.provider } }),
    () => ({ async *stream() {
      dispatches++;
      yield { type: "text", text: "fixture answer" };
      yield { type: "usage", inputTokens: 2, outputTokens: 1 };
      yield { type: "finish", reason: "stop" };
    } }));
  for (const planId of ["free", "pro"]) {
    const owner = "handler-" + planId;
    await accept(owner, "demo-v1");
    await admin.doc("plans/" + planId).set({ allowedModels: ["fixture"], dailyLimits: { chats: 2 } });
    await admin.doc("users/" + owner).set({ planId });
    const { requestId } = await issueRequest(owner);
    const invoke = () => handler.run({ auth: { uid: owner }, data: { requestId, question: "fixture" } });
    const before = dispatches;
    await service.set({ enabled: false, held: 0, spent: 0, ceiling: 20000000, maxConcurrent: 1, perMinute: 5 });
    await assert.rejects(invoke(), { code: "resource-exhausted" });
    assert.equal(dispatches, before);
    await service.update({ enabled: true });
    const first = await invoke();
    assert.deepEqual(await invoke(), first);
    assert.equal(dispatches, before + 1);
    assert.equal((await service.get()).get("spent"), 3000);
    assert.equal((await service.get()).get("held"), 0);
    const daily = await admin.doc("usage_records/" + owner + "_" + dayKey()).get();
    assert.equal(daily.get("chats"), 1);
    assert.equal(daily.get("knownNanoUsd"), 3000);
  }
});

it("quarantines an ambiguous paid refusal after a terminal write outage without redispatch", async () => {
  const { createAskAssistant } = await import("../../lib/callable/askAssistant.js");
  const { accept } = await import("../../lib/core/repositories/consent.js");
  const { issueRequest, operation, settle } = await import("../../lib/core/repositories/operations.js");
  const { reconcileCharge } = await import("../../lib/core/repositories/budget.js");
  const owner = "refusal-storage-outage";
  await accept(owner, "demo-v1");
  await admin.doc("plans/free").set({ allowedModels: ["fixture"], dailyLimits: { chats: 3 } });
  const service = admin.doc("spending/service");
  await service.set({ enabled: true, held: 0, spent: 0, ceiling: 20000000, maxConcurrent: 1, perMinute: 5 });
  const model = { key: "openai:fixture", provider: "openai", modelId: "fixture",
    capabilities: { contextTokens: 10000, maxOutputTokens: 8192 },
    pricing: { inputPerMTok: 1, outputPerMTok: 1, checkedOn: "fixture", source: "fixture" } };
  let dispatches = 0;
  const handler = createAskAssistant(() => ({ route: { model, modelId: model.modelId, provider: model.provider } }),
    () => ({ async *stream() {
      dispatches++;
      yield { type: "text", text: "provisional" };
      yield { type: "finish", reason: "refusal" };
    } }), async () => { throw new Error("synthetic unavailable"); });
  const { requestId } = await issueRequest(owner);
  const invoke = () => handler.run({ auth: { uid: owner }, data: { requestId, question: "fixture" } });
  await assert.rejects(invoke(), { code: "unavailable" });
  await assert.rejects(invoke(), { code: "aborted" });
  const ref = operation(owner, requestId);
  await ref.update({ recoverAt: new Date(0) });
  assert.equal(await settle(ref), true);
  assert.equal(await settle(ref), false);
  const snap = await ref.get();
  assert.equal(snap.get("refunded"), true);
  const thread = admin.doc("users/" + owner + "/conversations/" + snap.get("conversationId"));
  assert.equal((await thread.collection("messages").where("role", "==", "assistant").get()).size, 0);
  assert.ok((await service.get()).get("held") > 0);
  await reconcileCharge(requestId, 12, "synthetic-statement");
  await reconcileCharge(requestId, 12, "synthetic-statement");
  assert.equal((await service.get()).get("held"), 0);
  assert.equal((await service.get()).get("spent"), 12);
  const charge = await admin.doc("provider_charges/" + requestId).get();
  assert.equal(charge.get("measuredNanoUsd"), null);
  assert.equal(charge.get("reconciledNanoUsd"), 12);
  assert.equal((await ref.get()).get("costNanoUsd"), null);
  assert.equal(dispatches, 1);
});

it("backs off a failed projection so later chat recovery pages can advance", async () => {
  const { recoverExpired } = await import("../../lib/core/repositories/operations.js");
  const ref = admin.doc("users/recovery-fixture/operations/failed-projection");
  await ref.set({ state: "dispatching", recoverAt: new Date(0), uid: "recovery-fixture",
    day: "20260101", model: { key: "mock:mock", pricing: null, modelId: "mock", provider: "mock" },
    conversationId: "thread", answerId: "answer", userMessageId: "question", persona: "hang-tuah" });
  await recoverExpired();
  const snap = await ref.get();
  assert.equal(snap.get("state"), "dispatching");
  assert.equal(snap.get("recoveryFailures"), 1);
  assert.ok(snap.get("recoverAt").toMillis() > Date.now());
});

it("a delayed prior-minute reservation cannot reopen the UID rate bucket", async () => {
  const { db } = await import("../../lib/core/firebase.js");
  const { prepareHold } = await import("../../lib/core/repositories/budget.js");
  const model = { provider: "openai", capabilities: { contextTokens: 10000, maxOutputTokens: 8192 },
    pricing: { inputPerMTok: 1, outputPerMTok: 1, checkedOn: "fixture", source: "fixture" } };
  const service = db.doc("spending/service");
  await service.set({ enabled: true, held: 0, spent: 0, ceiling: 90000000, maxConcurrent: 4, perMinute: 1 });
  const claim = date => db.runTransaction(async tx => (await prepareHold(tx, "delayed-minute", model, date)).apply());
  await claim(new Date("2026-01-01T00:01:00Z"));
  await assert.rejects(claim(new Date("2026-01-01T00:00:59Z")), { code: "resource-exhausted" });
  assert.equal((await service.get()).get("held"), 18192000);
});

// Shared synthetic paid route for the fault-injection cases below. No network, no real price.
const PAID_FIXTURE = { key: "openai:fixture", provider: "openai", modelId: "fixture",
  capabilities: { contextTokens: 10000, maxOutputTokens: 8192 },
  pricing: { inputPerMTok: 1, outputPerMTok: 1, checkedOn: "fixture", source: "fixture" } };
async function paidFixture(owner) {
  const { accept } = await import("../../lib/core/repositories/consent.js");
  const operations = await import("../../lib/core/repositories/operations.js");
  const { createAskAssistant } = await import("../../lib/callable/askAssistant.js");
  await accept(owner, "demo-v1");
  await admin.doc("plans/free").set({ allowedModels: ["fixture"], dailyLimits: { chats: 5 } });
  const service = admin.doc("spending/service");
  await service.set({ enabled: true, held: 0, spent: 0, ceiling: 40000000, maxConcurrent: 1, perMinute: 10 });
  const route = () => ({ route: { model: PAID_FIXTURE, modelId: "fixture", provider: "openai" } });
  return {
    ...operations, service,
    handler: (...dependencies) => createAskAssistant(route, ...dependencies),
    ask: async (handler, data = {}, response) => {
      const { requestId } = await operations.issueRequest(owner);
      const call = () => handler.run({ auth: { uid: owner }, data: { requestId, question: "fixture", ...data } }, response);
      return { requestId, call };
    },
    chats: async () => (await admin.doc(`usage_records/${owner}_${dayKey()}`).get()).get("chats"),
  };
}
const answering = (onDispatch, pauseMs = 0) => () => ({ async *stream() {
  onDispatch();
  yield { type: "text", text: "first " };
  if (pauseMs) await new Promise(resolve => setTimeout(resolve, pauseMs));
  yield { type: "text", text: "second " };
  yield { type: "text", text: "third" };
  yield { type: "usage", inputTokens: 2, outputTokens: 1 };
  yield { type: "finish", reason: "stop" };
} });

it("releases an undispatched turn at once when setup fails, without waiting for the recovery worker", async () => {
  const owner = "setup-failure";
  const { ask, handler, service, operation, settle, chats } = await paidFixture(owner);
  let dispatches = 0;
  const broken = handler(() => { throw new Error("synthetic adapter construction failure"); });
  const failed = await ask(broken);
  await assert.rejects(failed.call());
  const op = await operation(owner, failed.requestId).get();
  assert.equal(op.get("state"), "settled");
  assert.equal(op.get("refunded"), true);
  assert.equal(await chats(), 0);
  assert.equal((await service.get()).get("held"), 0);
  assert.equal((await admin.doc(`users/${owner}/controls/paid`).get()).get("active"), 0);
  assert.equal((await admin.collection(`users/${owner}/activeThreads`).get()).size, 0);
  await op.ref.update({ recoverAt: new Date(0) });
  assert.equal(await settle(operation(owner, failed.requestId)), false, "the worker cannot refund it again");
  assert.equal(await chats(), 0);
  // The same thread accepts the next question immediately.
  const next = await ask(handler(answering(() => dispatches++)), {
    conversationId: op.get("conversationId"), retryOf: op.get("userMessageId") });
  assert.equal((await next.call()).answer, "first second third");
  assert.equal(dispatches, 1);
  assert.equal((await service.get()).get("spent"), 3000);
});

it("keeps an answer when only a draft checkpoint fails, and bounds a stalled checkpoint", async () => {
  const owner = "draft-failure";
  const { ask, handler, service, chats } = await paidFixture(owner);
  let dispatches = 0;
  let drafts = 0;
  const flaky = handler(answering(() => dispatches++, 5100), undefined, async () => { drafts++; throw new Error("synthetic unavailable"); });
  const stalled = handler(answering(() => dispatches++, 5100), undefined, () => { drafts++; return new Promise(() => {}); });
  const started = Date.now();
  for (const variant of [flaky, stalled]) {
    const turn = await ask(variant);
    const outcome = await Promise.race([turn.call(), new Promise(resolve => setTimeout(resolve, 12000, "stalled"))]);
    assert.equal(outcome.answer, "first second third");
  }
  assert.ok(Date.now() - started < 24000);
  assert.ok(drafts >= 2, "the checkpoint path ran in both variants");
  assert.equal(dispatches, 2);
  assert.equal(await chats(), 2);
  assert.equal((await service.get()).get("held"), 0);
});

it("stops delivering text once a checkpoint finds the account closed", async () => {
  const owner = "closed-mid-stream";
  const { ask, handler, operation, service } = await paidFixture(owner);
  const { requestDeletion } = await import("../../lib/core/repositories/deletion.js");
  const sent = [];
  let dispatches = 0;
  const closing = handler(() => ({ async *stream() {
    dispatches++;
    yield { type: "text", text: "before " };
    await requestDeletion(owner, Math.floor(Date.now() / 1000));
    await new Promise(resolve => setTimeout(resolve, 5100));
    yield { type: "text", text: "after" };
    yield { type: "finish", reason: "stop" };
  } }));
  const turn = await ask(closing, {}, { sendChunk: async chunk => { sent.push(chunk); } });
  await assert.rejects(turn.call());
  assert.deepEqual(sent.filter(chunk => chunk.type === "delta").map(chunk => chunk.text), ["before "]);
  assert.equal(dispatches, 1);
  const op = await operation(owner, turn.requestId).get();
  assert.equal(op.get("state"), "dispatching", "the charge stays open for erasure to quarantine");
  const thread = admin.doc(`users/${owner}/conversations/${op.get("conversationId")}`);
  assert.equal((await thread.collection("messages").where("role", "==", "assistant").get()).size, 0);
  assert.ok((await service.get()).get("held") > 0);
});

it("retries terminal capture after a transient outage without a second provider call", async () => {
  const owner = "terminal-retry";
  const { ask, handler, stageOutcome, service, operation, chats } = await paidFixture(owner);
  let dispatches = 0;
  let writes = 0;
  const flaky = handler(answering(() => dispatches++), async (ref, result) => {
    if (++writes === 1) throw new Error("synthetic unavailable");
    return stageOutcome(ref, result);
  });
  const turn = await ask(flaky);
  const first = await turn.call();
  assert.equal(first.answer, "first second third");
  assert.deepEqual(await turn.call(), first);
  assert.equal(dispatches, 1);
  assert.equal(writes, 2);
  assert.equal(await chats(), 1);
  assert.equal((await service.get()).get("spent"), 3000);
  const thread = admin.doc(`users/${owner}/conversations/${first.conversationId}`);
  assert.equal((await thread.collection("messages").where("role", "==", "assistant").get()).size, 1);
  assert.equal((await operation(owner, turn.requestId).get()).get("ambiguous"), false);
});

it("a delayed issuer cannot reopen an exhausted ticket minute", async () => {
  const owner = "ticket-minute";
  const { issueRequest } = await paidFixture(owner);
  const counter = admin.doc(`users/${owner}/controls/tickets`);
  const ahead = Math.floor(Date.now() / 60000) + 1;
  await counter.set({ minute: ahead, count: 20 });
  await assert.rejects(issueRequest(owner), { code: "resource-exhausted" });
  assert.deepEqual((await counter.get()).data(), { minute: ahead, count: 20 });
});

it("one sweep erases a multi-page account while another waits on an in-flight call", async () => {
  const { processDeletions } = await import("../../lib/core/repositories/deletion.js");
  const queue = admin.collection("account_deletions");
  const large = "erase-many-pages";
  const waiting = "erase-in-flight";
  for (let page = 0; page < 3; page++) {
    const batch = admin.batch();
    for (let n = 0; n < 100; n++) batch.set(admin.doc(`usage_records/${large}_${page}_${n}`), { uid: large, chats: 1 });
    await batch.commit();
  }
  const neighbor = admin.doc(`usage_records/${large}-neighbor_1`);
  await neighbor.set({ uid: large + "-neighbor", chats: 1 });
  const op = admin.doc(`users/${waiting}/operations/live`);
  await op.set({ uid: waiting, state: "dispatching", recoverAt: new Date(Date.now() + 200000), day: dayKey(),
    conversationId: "c", userMessageId: "q", model: { key: "mock:mock", provider: "mock", modelId: "mock", pricing: null } });
  for (const name of [large, waiting]) await queue.doc(name).set({ state: "queued", nextRun: new Date(0), receipt: name });
  await processDeletions();
  assert.equal((await queue.doc(large).get()).get("state"), "complete");
  assert.equal((await admin.collection("usage_records").where("uid", "==", large).get()).size, 0);
  assert.equal((await neighbor.get()).exists, true);
  const held = await queue.doc(waiting).get();
  assert.equal(held.get("state"), "queued");
  assert.ok(held.get("nextRun").toMillis() > Date.now(), "an in-flight call is revisited later, not spun on");
  assert.equal((await op.get()).exists, true);
});
