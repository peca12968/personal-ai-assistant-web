import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";

const { chromium, expect } = createRequire(import.meta.url)("@playwright/test");
const [origin, sha] = process.argv.slice(2);
const hosted = Boolean(origin);
const assets = new Map([
  ["index.html", "text/html"], ["style.css", "text/css"], ["app.mjs", "text/javascript"], ["drafts.mjs", "text/javascript"],
]);
let server;
let url;
let authorization = {};
if (hosted) {
  assert.match(sha, /^[a-f0-9]{40}$/);
  url = new URL("/assistant-drafts/", origin).href;
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  console.log("Ready for hidden authentication JSON.");
  const input = createInterface({ input: process.stdin, terminal: false });
  const [token] = JSON.parse(await new Promise(resolve => input.once("line", resolve)));
  input.close();
  if (process.stdin.isTTY) process.stdin.setRawMode(false);
  process.stdin.pause();
  assert.ok(token);
  authorization = { "OAI-Sites-Authorization": "Bearer " + token };
  for (const path of ["", ...assets.keys(), "build.json"]) {
    assert.equal((await fetch(url + path, { redirect: "manual" })).status, 401);
  }
  const manifest = await fetch(url + "build.json", { headers: authorization });
  assert.deepEqual(await manifest.json(), { repository: "personal-ai-assistant-web", commit: sha });
} else {
  server = createServer(async (request, response) => {
    const name = request.url.split("?")[0].slice(1) || "index.html";
    if (!assets.has(name)) return response.writeHead(404).end();
    const content = await readFile(new URL("../wwwroot/draft-demo/" + name, import.meta.url));
    response.writeHead(200, { "Content-Type": assets.get(name) + "; charset=utf-8" }).end(content);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  url = "http://127.0.0.1:" + server.address().port + "/";
}

let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 365, height: 790 } });
  if (hosted) await context.route(address => address.href.startsWith(url), async route => {
    const response = await route.fetch({ headers: { ...route.request().headers(), ...authorization }, maxRedirects: 0 });
    await route.fulfill({ response });
  });
  const left = await context.newPage();
  await left.goto(url);
  const openTab = async page => {
    const opened = context.waitForEvent("page");
    await page.getByRole("link", { name: "開啟第二個分頁" }).click();
    return await opened;
  };
  const right = await openTab(left);
  const observer = await openTab(right);
  const draft = page => page.getByRole("textbox", { name: "訊息草稿" });
  const save = page => page.getByRole("button", { name: "儲存草稿" });
  const resolve = page => page.getByRole("button", { name: "核對草稿" });
  const revision = (page, number) => expect(page.locator("#status")).toHaveText("已儲存版本 " + number);
  await Promise.all([left, right, observer].map(page => revision(page, 0)));
  await draft(left).fill("保留的輸入 <b>保持純文字</b>");
  await draft(right).fill("第一版");
  await save(right).click();
  await revision(right, 1);
  await expect(draft(observer)).toHaveValue("第一版");
  await resolve(left).click();
  await expect(left.locator("#saved-text")).toHaveText("第一版");
  await expect(left.locator("#editor-text b")).toHaveCount(0);
  await draft(right).fill("再次更新");
  await save(right).click();
  await revision(right, 2);
  await left.getByRole("button", { name: "保留目前輸入" }).click();
  await expect(left.locator("#review-status")).toHaveText("已儲存內容再次更新，請重新核對。");
  await expect(left.locator("#saved-text")).toHaveText("再次更新");
  await left.getByRole("button", { name: "保留目前輸入" }).click();
  await revision(left, 3);
  await expect(draft(right)).toHaveValue("保留的輸入 <b>保持純文字</b>");

  await draft(left).fill("未採用草稿");
  await draft(right).fill("");
  await save(right).click();
  await revision(right, 4);
  await resolve(left).click();
  await expect(left.locator("#saved-text")).toHaveText("（空白）");
  await left.getByRole("button", { name: "採用已儲存版本" }).click();
  await revision(left, 4);
  await expect(draft(left)).toHaveValue("");
  await left.reload();
  await revision(left, 4);
  await left.getByRole("combobox").selectOption("handoff");
  await revision(left, 0);
  await draft(left).fill("獨立的交班草稿");
  await save(left).click();
  await revision(left, 1);
  await expect(draft(right)).toHaveValue("");

  await left.getByRole("combobox").selectOption("requirements");
  await revision(left, 4);
  await draft(left).fill("並行儲存 A");
  await draft(right).fill("並行儲存 B");
  // Both editors already hold revision four. Race the storage operations.
  await Promise.all([left, right].map(page => page.evaluate(() => document.querySelector("#save").click())));
  await expect.poll(async () => {
    const statuses = await Promise.all([left, right].map(page => page.locator("#status").innerText()));
    return statuses.sort();
  }).toEqual(["另一個分頁已更新，請核對草稿。", "已儲存版本 5"].sort());
  assert.equal(await left.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  console.log("Draft demo passed: atomic concurrent saves, review CAS, saved-version adoption, persistence, session isolation, and mobile layout");
} finally {
  await browser?.close();
  server?.close();
}
