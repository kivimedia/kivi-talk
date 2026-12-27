/* 0.7.0: several requests at once. The main session stays on the call (call_next); slow work runs in
   background subagents that answer with call_say / call_confirm and their own request id. MCP does
   not say which agent made a call, so the id is what routes everything here. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { startBridge, mockOpenAI, post, sleep } from "./helpers.mjs";
import { estimateTokens } from "../server/bridge.mjs";

async function started(env) {
  const b = startBridge(env);
  await b.init();
  await b.tool("call_start", { focus: "testing" });
  return { b, page: await b.open() };
}
const isHello = (f) => f.type === "hello";
const statusOf = async (page) => (await page.get("status")).json();
async function waiting(page) {
  for (let i = 0; i < 400; i++) { if ((await statusOf(page)).nextPending) return; await sleep(25); }
  throw new Error("call_next never started waiting");
}
const toolRaw = async (b, name, args) => {
  const r = await b.rpc("tools/call", { name, arguments: args });
  return { isError: Boolean(r.result.isError), text: r.result.content[0].text };
};

/* r1 and r2 both handed to subagents, with the main session back in call_next: the normal state. */
async function twoJobs(env) {
  const { b, page } = await started(env);
  const events = page.sse();
  await events.waitFor(isHello);
  await page.post("typed", { text: "run the whole test suite" });
  await b.tool("call_next", { wait_seconds: 5 });
  await page.post("typed", { text: "write the changelog" });
  await b.tool("call_next", { wait_seconds: 5 });
  const main = b.tool("call_next", { wait_seconds: 60 });
  await waiting(page);
  return { b, page, events, main };
}

test("a request made while Claude listens is picked up at once, with other requests still open", async () => {
  const { b, page, events, main } = await twoJobs();
  try {
    const d = await page.post("delegate", { delegation_id: "d3", said: ["what time is it"], recent: [] });
    assert.equal(d.json.claudeWaiting, true);
    assert.equal(d.json.ahead, 0);
    const got = await main;
    assert.match(got, /^REQUEST r3 /);
    assert.match(got, /Also open right now: r1 "run the whole test suite", r2 "write the changelog"/, "so Claude can tell a follow-up or a clash from new work");
    assert.match(got, /background subagent/);
    const st = await statusOf(page);
    assert.deepEqual(st.items.map((i) => [i.id, i.state]), [["r1", "working"], ["r2", "working"], ["r3", "working"]]);
  } finally { await events.close(); b.stop(); }
});

test("work Claude handed off is not 'ahead' of a new request; work it is doing itself is", async () => {
  const { b, page, events, main } = await twoJobs();
  try {
    await page.post("typed", { text: "a quick one" });
    assert.match(await main, /^REQUEST r3 /);                    // Claude is on r3 itself, r1 and r2 run in the background
    const d = await page.post("delegate", { delegation_id: "d4", said: ["and another one"], recent: [] });
    assert.equal(d.json.claudeWaiting, false);
    assert.equal(d.json.ahead, 1, "only r3: the two background jobs hold nothing up");
    const st = await statusOf(page);
    assert.deepEqual(st.items.map((i) => Boolean(i.bg)), [true, true, false, false]);
  } finally { await events.close(); b.stop(); }
});

test("an answer says which request it is for when another is open or a newer one was made, and not otherwise", async () => {
  const { b, page, events, main } = await twoJobs();
  try {
    await b.tool("call_say", { id: "r2", text: "The changelog is written." });
    const second = await events.waitFor((f) => f.type === "say" && f.id === "r2");
    assert.equal(second.about, "write the changelog", "r1 is still open");
    await b.tool("call_say", { id: "r1", text: "All tests pass." });
    const first = await events.waitFor((f) => f.type === "say" && f.id === "r1");
    assert.equal(first.about, "run the whole test suite", "nothing else is open, but r2 was asked and answered since");
    await page.post("typed", { text: "thanks, what branch is this" });
    await main;
    await b.tool("call_say", { id: "r3", text: "The main branch." });
    const third = await events.waitFor((f) => f.type === "say" && f.id === "r3");
    assert.equal(third.about, undefined, "one request, its own answer: nothing to tell apart");
  } finally { await events.close(); b.stop(); }
});

test("the request an answer names is redacted and short, and the whole append still fits 500 tokens", async () => {
  const { b, page, events, main } = await twoJobs();
  try {
    await page.post("typed", { text: "use DB_PASSWORD=hunter2hunter2 and 把所有的文件都整理一下".repeat(1) + "整".repeat(300) });
    await main;
    await b.tool("call_say", { id: "r3", text: "好。".repeat(600) });
    const f = await events.waitFor((x) => x.type === "say" && x.id === "r3");
    assert.doesNotMatch(f.about, /hunter2/);
    assert.ok(f.about.length <= 83, `about is ${f.about.length} characters`);
    const framing = "Claude's answer to \"\" (other requests are open or newer, so first say in a few words which one this answers): ";
    assert.ok(estimateTokens(framing + f.about + f.text) <= 500, String(estimateTokens(framing + f.about + f.text)));
  } finally { await events.close(); b.stop(); }
});

test("with several requests open, call_say and call_confirm need the id instead of guessing the latest", async () => {
  const { b, page, events, main } = await twoJobs();
  try {
    const said = await toolRaw(b, "call_say", { text: "All done." });
    assert.equal(said.isError, true);
    assert.match(said.text, /r1, r2/);
    assert.match(said.text, /Nothing was spoken/);
    const asked = await toolRaw(b, "call_confirm", { action: "git push", why: "Push it." });
    assert.match(asked.text, /^DECLINED: no card was shown/);
    assert.match(asked.text, /r1, r2/);
    await sleep(100);
    assert.ok(!events.frames.some((f) => f.type === "say" || f.type === "confirm"), "nothing reached the page");
    assert.deepEqual((await statusOf(page)).inFlight.map((r) => r.id), ["r1", "r2"], "nothing was closed");
    await b.tool("call_say", { id: "r2", text: "Changelog done." });
    assert.equal((await toolRaw(b, "call_say", { text: "Hello again." })).isError, true, "one background job left: a remark with no id must not close it");
    assert.equal((await toolRaw(b, "call_say", { id: "none", text: "Hello again." })).isError, false);
    assert.deepEqual((await statusOf(page)).inFlight.map((r) => r.id), ["r1"]);
    await page.post("state", { state: "closed", reason: "bye" });
    await main;
  } finally { await events.close(); b.stop(); }
});

test("stopping r1 reaches Claude and r1's subagent, whoever calls first, and never r2's subagent", async () => {
  const { b, page, events, main } = await twoJobs();
  try {
    await page.post("cancel", { id: "r1" });
    // r2's subagent makes the next call: it hears nothing of it, and uses up nothing.
    const other = await b.tool("call_say", { id: "r2", text: "Half way.", final: false });
    assert.doesNotMatch(other, /STOP/);
    const told = await main;
    assert.match(told, /^STOP r1: the user cancelled "run the whole test suite"/, "the main session, at once");
    assert.match(told, /Stop the subagent working on r1, and only that one/);
    const own = await b.tool("call_say", { id: "r1", text: "Still testing.", final: false });
    assert.match(own, /^STOP r1: /, "r1's own subagent hears it too, though the main session already did");
    assert.doesNotMatch(own, /stop the subagent/i, "it is the subagent");
    assert.deepEqual((await statusOf(page)).items.map((i) => [i.id, i.state]), [["r1", "stopping"], ["r2", "working"]]);
  } finally { await events.close(); b.stop(); }
});

test("a stopped request that is closed stays stopped: a late subagent is not heard and gets no approval card", async () => {
  const { b, page, events, main } = await twoJobs();
  try {
    await page.post("cancel", { id: "r1" });
    await main;
    const closed = await b.tool("call_say", { id: "r1", text: "Stopped. Nothing was changed." });
    assert.match(closed, /answer to r1/);
    assert.doesNotMatch(closed, /say that in one short call_say line/, "Claude knew: it must not say it all again");
    const says = events.frames.filter((f) => f.type === "say").length;
    const late = await b.tool("call_say", { id: "r1", text: "All 400 tests pass!" });
    assert.match(late, /^STOP r1: /);
    assert.match(late, /nothing was spoken/i);
    const card = await b.tool("call_confirm", { id: "r1", action: "git push --force", why: "Push it." });
    assert.match(card, /DECLINED: the user cancelled r1 on the call\. Do not do it\./);
    await sleep(100);
    assert.equal(events.frames.filter((f) => f.type === "say").length, says, "nothing more was spoken");
    assert.ok(!events.frames.some((f) => f.type === "confirm"), "no card");
  } finally { await events.close(); b.stop(); }
});

test("one job's approval is not held up by a stop for another, and the card says whose it is", async () => {
  const { b, page, events, main } = await twoJobs();
  try {
    await page.post("cancel", { id: "r2" });
    const asked = b.tool("call_confirm", { id: "r1", action: "npm publish", why: "Publish it." });
    const card = await events.waitFor((f) => f.type === "confirm", 5000);
    assert.equal(card.request, "r1");
    await page.post("confirm", { id: card.id, approved: true });
    assert.match(await asked, /^APPROVED: /, "no STOP for r2 in front of it");
    assert.match(await main, /^STOP r2: /);
  } finally { await events.close(); b.stop(); }
});

test("talk said while Claude was busy is never left for a subagent, and wakes call_next at once", async () => {
  const { b, page, events, main } = await twoJobs();
  try {
    await page.post("typed", { text: "a quick one" });
    await main;                                                    // r3 is the main session's own
    const a = await page.post("delegate", { delegation_id: null, source: "aside", said: ["are you still there"], recent: [] });
    assert.equal(a.json.aside, true);
    assert.doesNotMatch(await b.tool("call_say", { id: "r1", text: "Running.", final: false }), /while you worked/, "r1's subagent is not told");
    const t0 = Date.now();
    const next = await b.tool("call_next", { wait_seconds: 20 });
    assert.match(next, /^Said on the call while you worked/);
    assert.ok(Date.now() - t0 < 4000, "not after the wait");
  } finally { await events.close(); b.stop(); }
});

test("call_say never tells a subagent to call call_next", async () => {
  const { b, events } = await twoJobs();
  try {
    const out = await b.tool("call_say", { id: "r1", text: "Running.", final: false });
    assert.match(out, /Sent to the call as the progress on r1/);
    assert.doesNotMatch(out, /call call_next/, "a subagent that calls it takes the main session's place");
  } finally { await events.close(); b.stop(); }
});

test("hang-up with jobs running: the hand-off says which, and a subagent's late call_say does not get the hand-off", async () => {
  const { b, page, events, main } = await twoJobs();
  try {
    await page.post("typed", { text: "and deploy it" });
    await main;                                                    // r3: picked up, not handed off
    await page.post("state", { state: "closed", reason: "bye" });
    const late = await b.tool("call_say", { id: "r1", text: "All tests pass." });
    assert.doesNotMatch(late, /CALL ENDED|whole conversation, oldest first/, "or two agents would finish the same work");
    assert.match(late, /nothing was spoken/);
    assert.match(late, /final message/);
    const end = await b.tool("call_next", { wait_seconds: 5 });
    assert.match(end, /^CALL ENDED \(bye\)/);
    const open = end.match(/^Handed to you but not answered on the call: (.*)$/m)[1];
    const note = "a subagent may still be on it: wait for its result, never start it a second time";
    assert.equal(open.split(note).length - 1, 2, open);
    assert.match(open, /r3 "and deploy it"$/, "r3 was never handed off, so it is simply still to do");
  } finally { await events.close(); b.stop(); }
});

test("request ids go on counting in the next call, so a job left from the last one cannot answer it", async () => {
  const { b, page, events, main } = await twoJobs();
  try {
    await page.post("cancel", { id: "r2" });
    await main;
    await page.post("state", { state: "closed", reason: "bye" });
    await b.tool("call_next", { wait_seconds: 5 });
    const r = await fetch(page.base + "restart", { method: "POST", headers: { cookie: page.cookie, "content-type": "application/json" }, body: "{}" });
    const base = new URL((await r.json()).url, page.base).href, cookie = r.headers.get("set-cookie").split(";")[0];
    await post(base + "typed", { text: "new call, new request" }, { cookie });
    assert.match(await b.tool("call_next", { wait_seconds: 5 }), /^REQUEST r3 /);
    await b.tool("call_say", { id: "r1", text: "The old job is done." });
    assert.deepEqual(JSON.parse(await b.tool("call_status")).inFlight.map((x) => x.id), ["r3"], "still open");
    assert.match(await b.tool("call_confirm", { id: "r2", action: "rm -rf x", why: "Clean." }), /^DECLINED: the user cancelled r2/, "stopped on the last call, still stopped");
  } finally { await events.close(); b.stop(); }
});

test("a late empty delegation belongs to the newest request, even when an older one is still open", async () => {
  const { b, page } = await started();
  try {
    await page.post("typed", { text: "long job" });
    await b.tool("call_next", { wait_seconds: 5 });              // r1 runs in the background
    const main = b.tool("call_next", { wait_seconds: 30 });
    await waiting(page);
    await page.post("delegate", { delegation_id: null, source: "overheard", said: ["what time is it"], recent: [] });
    await main;
    await b.tool("call_say", { id: "r2", text: "It is noon." });
    const late = await page.post("delegate", { delegation_id: "d7", said: [], recent: [] });
    assert.deepEqual([late.json.id, late.json.answered], ["r2", true], "not attached to r1, whose answer is still to come");
  } finally { b.stop(); }
});

test("the voice is told that Claude works on several things at once, and that answers can come in any order", async () => {
  const oa = await mockOpenAI();
  const { b, page } = await started({ TTC_OPENAI_BASE: oa.base, TTC_OPTION_OPENAI_API_KEY: "sk-test-" + "x".repeat(40) });
  try {
    await page.post("live", { sdp: "v=0 offer" });
    const brief = JSON.parse(oa.seen.find((s) => s.url === "/v1/live/sessions").body).session.instructions;
    assert.doesNotMatch(brief, /one request at a time/);
    assert.match(brief, /several requests at the same time/);
    assert.match(brief, /any order/);
    assert.match(brief, /say which request/);
  } finally { b.stop(); oa.close(); }
});

/* Seen in a real session: a subagent started its command in the background and ended without
   answering. The main session, blocked in call_next, heard nothing, and the request hung. */
test("a background job that goes silent sends Claude to check on it, and one that reports does not", async () => {
  const { b, page, events, main } = await twoJobs({ TTC_CHECK_JOB_SECONDS: "3" });
  try {
    const talker = setInterval(() => { b.tool("call_say", { id: "r2", text: "Still writing.", final: false }).catch(() => {}); }, 700);
    let got;
    try { got = await main; } finally { clearInterval(talker); }
    assert.match(got, /^CHECK r1: /);
    assert.match(got, /"run the whole test suite"/);
    assert.match(got, /finished or failed without answering, answer r1 yourself/);
    assert.match(got, /still working, leave it alone/);
    assert.doesNotMatch(got, /r2/, "r2 keeps reporting");
    // Told once, then less often: a long job that really is working is not asked about over and over.
    await b.tool("call_say", { id: "r2", text: "The changelog is written." });
    const t0 = Date.now();
    assert.match(await b.tool("call_next", { wait_seconds: 60 }), /^CHECK r1: /);
    assert.ok(Date.now() - t0 > 4500, "the second check waits twice as long");
    await b.tool("call_say", { id: "r1", text: "All tests pass." });
    assert.match(await b.tool("call_next", { wait_seconds: 7 }), /^Nothing new yet/, "nothing open, nothing to check");
  } finally { await events.close(); b.stop(); }
});
