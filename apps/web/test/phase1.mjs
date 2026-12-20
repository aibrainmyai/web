// Run under firebase emulators:exec after a demo build. Network is limited to emulator loopback.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const { chromium } = await import(process.env.MYAI_PLAYWRIGHT ?? "playwright");
assert.equal(process.env.GCLOUD_PROJECT, "demo-myai");
assert.equal(process.env.NEXT_PUBLIC_USE_EMULATORS, "true");
assert.equal(process.env.AI_PROVIDER_OVERRIDE, "mock");
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, "127.0.0.1:8080");
const origin = "http://127.0.0.1:3327";
const server = spawn("apps/web/node_modules/.bin/next", ["start", "apps/web", "-H", "127.0.0.1", "-p", "3327"], { stdio: "inherit" });
let browser;
try {
  for (let i = 0; i < 30; i++) {
    if (await fetch(origin).then(r => r.ok).catch(() => false)) break;
    await delay(500);
  }
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await context.route("**/*", route => {
    const { hostname } = new URL(route.request().url());
    return hostname === "127.0.0.1" ? route.continue() : route.abort();
  });
  await context.addInitScript(() => {
    delete window.SpeechRecognition;
    delete window.webkitSpeechRecognition;
  });
  const page = await context.newPage();
  const button = name => page.getByRole("button", { name, exact: true });
  // Enter is ignored until the thread has loaded, so wait for Send to be enabled as a person would.
  const sendFrom = async tab => {
    await tab.locator('button[type="submit"]:enabled', { hasText: "Send" }).waitFor();
    await tab.locator("#composer").press("Enter");
  };
  await page.goto(origin + "/register");
  await page.locator("[name=displayName]").fill("Demo Tester");
  const email = randomUUID() + "@example.test";
  const password = randomUUID();
  await page.locator("[name=email]").fill(email);
  await page.locator("[name=password]").fill(password);
  await page.locator("[name=acceptTerms]").check();
  await button("Create account").click();
  const composer = page.locator("#composer");
  await composer.waitFor();
  assert.equal(await button("Mic").count(), 0);
  await page.getByRole("radiogroup", { name: "Hologram body" }).getByRole("radio").nth(1).click();
  for (const name of ["Hang Tuah", "Hang Jebat", "Hang Lekir"]) {
    await page.getByRole("radio", { name, exact: true }).click();
    await composer.fill("Hello " + name);
    await sendFrom(page);
    await page.getByText(new RegExp("^\\[MOCK\\].*Hello " + name)).waitFor();
    await page.waitForFunction(() => !document.querySelector('[aria-label="Assistant"] button:disabled'));
  }
  await page.reload();
  await page.getByText(/\[MOCK\]/).nth(2).waitFor();
  assert.equal(await page.getByText(/\[MOCK\]/).count(), 3);
  await page.setViewportSize({ width: 390, height: 844 });
  await button("Hide hologram").click();
  await button("Show hologram").click();
  await page.locator("#mobile-hologram").waitFor();
  const threadUrl = page.url();
  await page.goto(origin + "/usage");
  await page.getByText("3 / 20", { exact: true }).waitFor();
  await page.goto(threadUrl);
  await composer.fill("Recovery check #mock-slow");
  await sendFrom(page);
  await page.getByText(/^\[MOCK\]/).nth(3).waitFor();
  await page.goto(origin + "/history");
  await page.goto(threadUrl);
  await page.context().setOffline(true);
  await page.waitForFunction(() => !navigator.onLine);
  await page.context().setOffline(false);
  await page.reload();
  await page.getByText(/^\[MOCK\].*Recovery check/).waitFor({ timeout: 45000 });
  assert.equal(await page.getByText(/^\[MOCK\]/).count(), 4);
  await page.goto(origin + "/usage");
  await page.getByText("4 / 20", { exact: true }).waitFor();
  await page.goto(origin + "/history");
  await button("Rename").click();
  await page.getByLabel("Conversation title").fill("Smoke history");
  await button("Save").click();
  await page.getByText("Smoke history", { exact: true }).last().waitFor();
  await button("Archive").click();
  await page.getByRole("main").getByText("No conversations yet.").waitFor();
  // The journey above covers the hologram. Recovery does not need it, and software WebGL starves a CI runner.
  await page.setViewportSize({ width: 900, height: 900 });
  await page.evaluate(() => localStorage.setItem("myai.hologram.open", "false"));
  // Each recovery case starts from its own page load and is reported separately.
  const failures = [];
  async function check(name, run) {
    try {
      // A ticket or an exhausted quota left by one case must not decide the next.
      if ((await readChats()) >= 20) await writeChats(startingChats);
      await page.goto(origin + "/usage");
      await page.evaluate(() => {
        for (const key of Object.keys(localStorage)) if (key.startsWith("myai.request.")) localStorage.removeItem(key);
      });
      await run();
      console.log("PASS " + name);
    } catch (error) {
      failures.push(name);
      console.log("FAIL " + name + ": " + String(error.message).split("\n")[0], error.actual ?? "", error.expected ?? "");
    }
  }
  const owner = { Authorization: "Bearer owner", "Content-Type": "application/json" };
  const accounts = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/projects/demo-myai/accounts:query",
    { method: "POST", headers: owner, body: "{}" }).then(r => r.json());
  const uid = accounts.userInfo.find(account => account.email === email).localId;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" }).format(new Date()).replaceAll("-", "");
  const quota = `http://127.0.0.1:8080/v1/projects/demo-myai/databases/(default)/documents/usage_records/${uid}_${today}`;
  const readChats = async () => Number((await fetch(quota, { headers: owner }).then(r => r.json())).fields.chats.integerValue);
  const writeChats = chats => fetch(quota + "?updateMask.fieldPaths=chats",
    { method: "PATCH", headers: owner, body: JSON.stringify({ fields: { chats: { integerValue: String(chats) } } }) });
  const waiting = page.getByText(/Waiting for confirmation/);
  const startingChats = await readChats();

  await check("a new briefing is independent of an answer still being written", async () => {
    await page.goto(origin + "/chat");
    await composer.fill("Background question #mock-slow");
    await sendFrom(page);
    await page.getByText(/^\[MOCK\]/).waitFor();
    await page.getByRole("link", { name: "+ New briefing" }).first().click();
    await page.waitForURL(url => url.pathname === "/chat");
    await composer.fill("Independent question");
    await sendFrom(page);
    await page.getByText(/^\[MOCK\].*Independent question/).waitFor();
    const current = page.url();
    await delay(12000); // outlasts the slow answer and two recovery polls
    assert.equal(page.url(), current);
    assert.equal(await page.getByText(/^\[MOCK\].*Independent question/).count(), 1);
  });

  await check("a second tab keeps its text while the first tab's answer is pending", async () => {
    await page.goto(origin + "/chat");
    await composer.fill("Shared thread");
    await sendFrom(page);
    await page.getByText(/^\[MOCK\].*Shared thread/).waitFor();
    const tab = await context.newPage();
    await tab.setViewportSize({ width: 900, height: 900 });
    const tabComposer = tab.locator("#composer");
    await tab.goto(page.url());
    await tab.getByText(/^\[MOCK\].*Shared thread/).waitFor();
    const before = await readChats();
    await tabComposer.fill("Second tab question"); // ready first, so only the key press races the answer
    await composer.fill("First tab #mock-slow");
    await sendFrom(page);
    await page.getByText(/^\[MOCK\]/).nth(1).waitFor();
    await sendFrom(tab);
    assert.equal(await tabComposer.inputValue(), "Second tab question");
    await tab.getByText(/Waiting for confirmation/).waitFor();
    await tab.getByText(/^\[MOCK\].*First tab/).waitFor();
    assert.equal(await tabComposer.inputValue(), "Second tab question", "recovery keeps the unsent text");
    await sendFrom(tab);
    await tab.getByText(/^\[MOCK\].*Second tab question/).waitFor();
    assert.equal(await readChats(), before + 2);
    await tab.close();
  });

  await check("a question rejected before admission can be retried without a stuck pending state", async () => {
    const before = await readChats();
    await writeChats(20);
    await page.goto(origin + "/chat");
    await composer.fill("Over the limit");
    await sendFrom(page);
    await page.getByText(/reached today.s question limit/).waitFor();
    await button("Try again").waitFor(); // rendered only when no request is pending
    assert.equal(await waiting.count(), 0);
    await writeChats(before);
    await button("Try again").click();
    await page.getByText(/^\[MOCK\].*Over the limit/).waitFor();
    assert.equal(await page.getByRole("main").getByText("Over the limit", { exact: true }).count(), 1);
    assert.equal(await readChats(), before + 1);
  });

  await check("a refunded question offers an explicit retry, including after a reload", async () => {
    const before = await readChats();
    await page.goto(origin + "/chat");
    const question = "Refund me #mock-http-429";
    await composer.fill(question);
    await sendFrom(page);
    await page.waitForURL(/\/chat\/.+/);
    await button("Try again").waitFor();
    await page.reload();
    await button("Try again").click();
    await page.getByRole("alert").filter({ hasText: /\w/ }).first().waitFor();
    assert.equal(await page.getByRole("main").getByText(question, { exact: true }).count(), 1);
    assert.equal(await readChats(), before, "neither failed attempt used quota");
  });
  assert.deepEqual(failures, []);
  await page.goto(origin + "/settings");
  await button("Sign out").last().click();
  await page.waitForURL(/login/);
  await page.locator("[name=email]").fill(email);
  await page.locator("[name=password]").fill(password);
  await page.locator("button[type=submit]").click();
  await page.waitForURL(url => ["/chat", "/settings"].includes(url.pathname));
  await page.goto(origin + "/settings");
  await button("Delete account").click();
  await page.getByLabel("Current password").fill(password);
  const receipt = page.waitForEvent("dialog");
  const deletion = button("Permanently delete my account").click();
  const dialog = await receipt;
  assert.match(dialog.message(), /Cleanup is pending/);
  await dialog.accept();
  await deletion;
  await page.waitForURL(/login/);
  console.log("Phase 1 browser smoke passed");
} finally {
  await browser?.close();
  server.kill();
}
