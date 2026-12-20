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
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
  await page.route("**/*", route => {
    const { hostname } = new URL(route.request().url());
    return hostname === "127.0.0.1" ? route.continue() : route.abort();
  });
  await page.addInitScript(() => {
    delete window.SpeechRecognition;
    delete window.webkitSpeechRecognition;
  });
  const button = name => page.getByRole("button", { name, exact: true });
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
    await composer.press("Enter");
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
  await composer.press("Enter");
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
