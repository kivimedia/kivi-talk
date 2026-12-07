import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startBridge, sleep } from "./helpers.mjs";

/* 0.6.9 playback signal. 3-Dec-2026: the user talked to Kivi Talk with a Zoom call open; the voice
   went out through his own meeting audio and the meeting's notetaker wrote Claude's words under
   his name. The bridge now tells one address the user chose when the voice starts and stops,
   with the timing only. */

async function receiver() {
  const got = [];
  const srv = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      got.push({ auth: req.headers.authorization || "", path: req.url, body: JSON.parse(body || "{}") });
      res.setHeader("content-type", "application/json");
      res.end("{\"ok\":true}");
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${srv.address().port}/talk-playback`, got, close: () => srv.close() };
}

async function opened(env) {
  const b = startBridge(env);
  await b.init();
  await b.tool("call_start", { focus: "testing" });
  const page = await b.open();
  return { b, page };
}

async function pageConfig(page) {
  const html = await (await page.get("")).text();
  return JSON.parse(html.match(/<script type="application\/json" id="cfg">(.*?)<\/script>/s)[1]);
}

async function until(check, ms = 3000) {
  for (let t = 0; t < ms && !check(); t += 25) await sleep(25);
  return check();
}

test("playback signal is off unless set up: nothing is sent and the page does not measure", async () => {
  const { b, page } = await opened();
  try {
    assert.equal((await pageConfig(page)).playbackSignal, false);
    const r = await page.post("playback", { state: "start" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true, forwarded: false });
  } finally { b.stop(); }
});

test("a plain http address that is not this computer is never used", async () => {
  const { b, page } = await opened({ TTC_PLAYBACK_WEBHOOK_URL: "http://example.com/hook" });
  try {
    assert.equal((await pageConfig(page)).playbackSignal, false);
    assert.deepEqual((await page.post("playback", { state: "start" })).json, { ok: true, forwarded: false });
  } finally { b.stop(); }
});

test("start and end reach the chosen address in order, with the token and the timing only", async () => {
  const hook = await receiver();
  const { b, page } = await opened({
    TTC_PLAYBACK_WEBHOOK_URL: hook.url, TTC_PLAYBACK_WEBHOOK_TOKEN: "tok-123", TTC_PLAYBACK_SPEAKER: "Ziv Raviv",
  });
  try {
    assert.equal((await pageConfig(page)).playbackSignal, true);
    assert.equal((await page.post("playback", { state: "louder" })).status, 400);
    assert.deepEqual((await page.post("playback", { state: "start" })).json, { ok: true, forwarded: true });
    assert.deepEqual((await page.post("playback", { state: "end" })).json, { ok: true, forwarded: true });
    assert.ok(await until(() => hook.got.length === 2), "both signals arrived");
    assert.deepEqual(hook.got.map((g) => g.body.state), ["start", "end"]);
    for (const g of hook.got) {
      assert.equal(g.auth, "Bearer tok-123");
      assert.equal(g.path, "/talk-playback");
      assert.deepEqual(Object.keys(g.body).sort(), ["at", "call", "source", "speaker", "state"]);
      assert.equal(g.body.source, "kivi-talk");
      assert.equal(g.body.speaker, "Ziv Raviv");
      assert.ok(Number.isFinite(g.body.at));
    }
    // The voice is still sounding when the page hangs up: the end is sent for it.
    await page.post("playback", { state: "start" });
    await page.post("state", { state: "closed", reason: "You ended the call." });
    assert.ok(await until(() => hook.got.length === 4), "the call's end closed the open playback");
    assert.deepEqual(hook.got.slice(2).map((g) => g.body.state), ["start", "end"]);
  } finally { b.stop(); hook.close(); }
});
