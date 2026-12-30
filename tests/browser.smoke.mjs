// Optional development smoke test. Requires Playwright and a local Chromium.
// Not part of npm test: Mock server and policy tests do not need a browser.
import { createRequire } from "node:module";
import { once } from "node:events";
import assert from "node:assert/strict";
import { createDemoServer } from "../prototype/server.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const executablePath = process.argv[2];
const server = createDemoServer().listen(0, "127.0.0.1");
await once(server, "listening");
const url = "http://127.0.0.1:" + server.address().port;
let browser;
try {
  browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), headless: true });
  for (const width of [320, 390, 1280]) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    const errors = [], external = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", request => {
      if (!request.url().startsWith(url + "/")) external.push(request.url());
    });
    await page.goto(url);
    await page.getByLabel("@Muse (Mock)", { exact: true }).check();
    const before = await page.locator(".message").count();
    await page.getByRole("textbox", { name: "メッセージ" }).fill("<img src=x onerror=alert(1)> @Claude");
    await page.getByRole("button", { name: "送信" }).click();
    await page.waitForFunction(n => document.querySelectorAll(".message").length === n, before + 2);
    assert.equal(await page.locator(".bubble img").count(), 0);
    const last = await page.locator(".message").last().innerText();
    assert.match(last, /Muse/); assert.doesNotMatch(last, /Claude/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.getByLabel("@Muse (Mock)", { exact: true }).uncheck();
    await page.getByRole("textbox", { name: "メッセージ" }).fill("@Claude 普通の文字列");
    await page.getByRole("button", { name: "送信" }).click();
    await page.waitForFunction(n => document.querySelectorAll(".message").length === n, before + 3);
    await page.reload();
    await page.waitForFunction(n => document.querySelectorAll(".message").length === n, before + 3);
    assert.deepEqual(errors, []); assert.deepEqual(external, []);
    console.log(width + "px passed");
    await page.close();
  }
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
