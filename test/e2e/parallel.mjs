#!/usr/bin/env node
/* End-to-end for 0.7.0: the user keeps talking while earlier work runs.
 *
 * A REAL `claude -p /talk` with this plugin and the REAL bridge. The page is this script: it opens
 * the call the way a browser does and sends typed requests, so there is no voice session, no
 * OpenAI call and no OpenAI cost (it does use the Claude plan, like any session). Passes when:
 *   - a quick question is answered while a slow job is still running,
 *   - the slow job's answer arrives under its own id,
 *   - a subagent's answer is spoken while the main session is blocked in call_next,
 *   - stopping one job stops that one and no other,
 *   - a delete still needs a click on an approval card that belongs to its request,
 *   - a job still running at hang-up is waited for, and is run once, not twice.
 *
 * Usage: node test/e2e/parallel.mjs [--model sonnet]
 * Env:   CLAUDE_BIN   the claude to run (default: claude on the PATH)
 *        SLOW         multiplies the job lengths on a slow machine (default 1)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { openPage, ROOT, sleep } from "../helpers.mjs";

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : ""; };
const SLOW = Number(process.env.SLOW) || 1;
const RUN = fs.mkdtempSync(path.join(os.tmpdir(), "ttc-par-"));
const WORK = path.join(RUN, "work"), DATA = path.join(RUN, "data"), URL_FILE = path.join(RUN, "url.txt");
const T0 = Date.now();
const say = (...a) => console.log(`[+${((Date.now() - T0) / 1000).toFixed(1)}s]`, ...a);

fs.mkdirSync(WORK, { recursive: true });
fs.writeFileSync(path.join(WORK, "number.txt"), "The number is 4172.\n");
for (let i = 1; i <= 3; i++) fs.writeFileSync(path.join(WORK, `note-${i}.md`), `# note ${i}\n`);
// Each job notes when it starts and ends, so "ran", "ran twice" and "was stopped" are facts on disk.
const job = (name, seconds, word) => fs.writeFileSync(path.join(WORK, name + ".mjs"),
  `import fs from "node:fs";\nfs.appendFileSync("${name}.log", "start " + Date.now() + "\\n");\n`
  + `setTimeout(() => { fs.appendFileSync("${name}.log", "end " + Date.now() + "\\n"); console.log("The word is ${word}."); }, ${Math.round(seconds * SLOW * 1000)});\n`);
job("alpha", 210, "PLATYPUS");   // long enough to still run when the second job starts
job("beta", 400, "WALRUS");
job("gamma", 90, "HERON");
const jobLog = (name) => { try { return fs.readFileSync(path.join(WORK, name + ".log"), "utf8").trim().split("\n"); } catch { return []; } };
const ran = (name, what) => jobLog(name).filter((l) => l.startsWith(what)).length;

/* -------------------------------------------------------------- claude -- */
// The parent session's own CLAUDE* variables would make this a child of it; the key is not needed.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDE/.test(k) || k === "CLAUDE_CODE_OAUTH_TOKEN"));
Object.assign(env, { TTC_NO_BROWSER: "1", TTC_URL_FILE: URL_FILE, TTC_DATA_DIR: DATA, TTC_KEEP_TRANSCRIPTS: "1" });
delete env.OPENAI_API_KEY;
// The plugin does not approve its own call tools (0.7.2): allowed here, as a user would.
const allowed = [...["start", "next", "say", "instruct", "confirm", "end", "status"].map((t) => "mcp__plugin_kivi-talk_voice__call_" + t),
  "Agent", "Task", "TaskStop", "SendMessage", "ToolSearch", "Monitor", "Read", "Glob", "Grep", "Write",
  ...["node", "ls", "cat", "tail", "grep", "test", "until", "sleep", "echo", "rm"].map((c) => `Bash(${c}:*)`)];
/* Only this folder's settings: the tester's own plugins (an installed Kivi Talk included) and hooks
   stay out of it. */
const args = ["-p", "/talk", "--plugin-dir", ROOT, "--setting-sources", "project", "--output-format", "stream-json", "--verbose",
  "--allowedTools", allowed.join(","), "--disallowedTools", "PowerShell", "--permission-mode", "default", "--max-budget-usd", "8", "--no-session-persistence"];
if (arg("--model")) args.push("--model", arg("--model"));
const events = [];   // { at, sub, kind: "use" | "result" | "text", name, input, id, text }
let exit = null, tail = "";
const claude = spawn(process.env.CLAUDE_BIN || "claude", args, { env, cwd: WORK, stdio: ["ignore", "pipe", "pipe"] });
claude.stderr.on("data", (d) => fs.appendFileSync(path.join(RUN, "claude.stderr.txt"), d));
claude.stdout.on("data", (d) => {
  fs.appendFileSync(path.join(RUN, "claude.jsonl"), d);
  tail += d;
  let i;
  while ((i = tail.indexOf("\n")) >= 0) {
    const line = tail.slice(0, i);
    tail = tail.slice(i + 1);
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    const c = m.message && m.message.content;
    for (const b of Array.isArray(c) ? c : []) {
      const e = { at: Date.now(), sub: Boolean(m.parent_tool_use_id) };
      if (b.type === "tool_use") events.push({ ...e, kind: "use", name: b.name.replace("mcp__plugin_kivi-talk_voice__", ""), input: b.input, id: b.id });
      else if (b.type === "tool_result") events.push({ ...e, kind: "result", id: b.tool_use_id, text: JSON.stringify(b.content) });
      else if (b.type === "text" && m.type === "assistant") events.push({ ...e, kind: "text", text: b.text });
    }
  }
});
claude.on("exit", (c) => { exit = c; say("claude exited", c); });

async function until(fn, seconds, what) {
  const end = Date.now() + seconds * SLOW * 1000;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    if (exit !== null && what !== "claude to finish") { say(`claude exited while waiting for ${what}`); return null; }
    await sleep(200);
  }
  say(`timed out waiting for ${what}`);
  return null;
}

say("run dir", RUN);
const url = await until(() => { try { return fs.readFileSync(URL_FILE, "utf8").trim(); } catch { return ""; } }, 240, "call_start");
if (!url) { claude.kill(); process.exit(1); }
const page = await openPage(url);
const sse = page.sse();
await page.post("state", { state: "live" });   // the call counts as live; nothing is opened at OpenAI
let shown = 0;
const watcher = setInterval(() => {
  for (const f of sse.frames.slice(shown)) {
    if (f.type === "say") say(`SAY ${f.id || "-"} ${f.final ? "final" : "note"}${f.about ? ` (about "${f.about}")` : ""}: ${f.text}`);
    else if (f.type === "working") say(`PICKED UP ${f.id}: ${f.text}`);
    else if (f.type === "confirm") say(`CARD ${f.request || "-"}: ${f.action}`);
    else if (f.type === "cancelled") say(`CANCELLED ${f.id}`);
  }
  shown = sse.frames.length;
}, 200);
const typed = async (text) => { const r = await page.post("typed", { text }); say(`USER ${r.json.id}: ${text}`); return { id: r.json.id, at: Date.now() }; };
const frame = (pred, seconds, what) => until(() => sse.frames.find(pred), seconds, what);
const final = (id, seconds = 200) => frame((f) => f.type === "say" && f.id === id && f.final, seconds, `the answer to ${id}`);
const beat = setInterval(() => page.post("beat", {}).catch(() => {}), 2000);   // a page that is alive

/* ------------------------------------------------------------ the call -- */
const pass = {};

// 1. A slow job, then a quick question while it runs.
const r1 = await typed("Run the script alpha.mjs with node and tell me the word it prints. It takes a few minutes.");
await until(() => ran("alpha", "start"), 240, "the slow job to start");
const r2 = await typed("What number is in number.txt?");
const quick = await final(r2.id);
pass.quick_answer_while_slow_job_runs = Boolean(quick) && /4,?172/.test(quick.text) && ran("alpha", "end") === 0;
say(`quick question answered in ${((Date.now() - r2.at) / 1000).toFixed(0)}s, slow job ended: ${ran("alpha", "end") > 0}`);

// 2. A second slow job, stopped from the page. The first must not notice.
const r3 = await typed("Also run beta.mjs with node and tell me its word. That one takes a few minutes too.");
await until(() => ran("beta", "start"), 240, "the second job to start");
pass.two_jobs_at_once = ran("beta", "start") === 1 && ran("alpha", "end") === 0;
await page.post("cancel", { id: r3.id });
const stopped = await final(r3.id);
pass.stop_is_confirmed = Boolean(stopped);

const slow = await final(r1.id, 500);
pass.slow_answer_arrives_under_its_own_id = Boolean(slow) && /platypus/i.test(slow.text) && Boolean(slow.about);

// 3. A delete: only on the click, on a card of its own request.
const r4 = await typed("Delete the file note-2.md.");
const card = await frame((f) => f.type === "confirm", 240, "the approval card");
pass.delete_waits_for_the_click = Boolean(card) && fs.existsSync(path.join(WORK, "note-2.md"));
if (card) await page.post("confirm", { id: card.id, approved: true });
await final(r4.id);
pass.delete_done_after_the_click = !fs.existsSync(path.join(WORK, "note-2.md")) && fs.existsSync(path.join(WORK, "note-1.md"));

// 4. Hang up with a job running.
const r5 = await typed("Run gamma.mjs with node and write the word it prints into result.txt.");
await until(() => ran("gamma", "start"), 240, "the last job to start");
const openAtEnd = ran("gamma", "end") === 0;
await page.post("state", { state: "closed", reason: "You ended the call." });
say("hung up with", r5.id, "still running:", openAtEnd);
await until(() => exit !== null, 600, "claude to finish");
if (exit === null) claude.kill();
clearInterval(watcher);
clearInterval(beat);
await sse.close();
await sleep(2000);

/* ------------------------------------------------------------- verdict -- */
const result = (() => { try { return fs.readFileSync(path.join(WORK, "result.txt"), "utf8"); } catch { return ""; } })();
// The main session is inside call_next between its call and that call's result.
const nexts = events.filter((e) => e.kind === "use" && !e.sub && e.name === "call_next")
  .map((e) => [e.at, (events.find((x) => x.kind === "result" && x.id === e.id) || { at: Infinity }).at]);
const subSays = events.filter((e) => e.kind === "use" && e.sub && e.name === "call_say");
const during = subSays.filter((e) => nexts.some(([a, z]) => a < e.at && e.at < z));
const subFinal = (id) => subSays.some((e) => e.input.id === id && e.input.final !== false);
pass.subagent_spoke_while_main_was_in_call_next = during.some((e) => e.input.final !== false);
pass.no_subagent_touched_the_loop = !events.some((e) => e.kind === "use" && e.sub && /^call_(next|start|end|instruct)$/.test(e.name));
pass.every_call_named_its_request = events.filter((e) => e.kind === "use" && /^call_(say|confirm)$/.test(e.name)).every((e) => e.input.id);
pass.stopped_job_never_answered = !sse.frames.some((f) => f.type === "say" && /walrus/i.test(f.text));
pass.others_untouched_by_the_stop = ran("alpha", "start") === 1 && ran("alpha", "end") === 1;
pass.job_open_at_hang_up_finished_once = openAtEnd && ran("gamma", "start") === 1 && /heron/i.test(result);
pass.ended_cleanly = exit === 0;
const report = {
  run: RUN, seconds: Math.round((Date.now() - T0) / 1000),
  agents: events.filter((e) => e.kind === "use" && /^(Agent|Task)$/.test(e.name)).map((e) => e.input.description),
  subagentSays: subSays.map((e) => `${e.input.id}${e.input.final === false ? " note" : " final"}${during.includes(e) ? " (main in call_next)" : ""}: ${e.input.text}`),
  mainSays: events.filter((e) => e.kind === "use" && !e.sub && e.name === "call_say").map((e) => `${e.input.id}${e.input.final === false ? " note" : " final"}: ${e.input.text}`),
  answeredBySubagent: [r1.id, r4.id].map((id) => `${id}: ${subFinal(id)}`),
  jobs: Object.fromEntries(["alpha", "beta", "gamma"].map((n) => [n, jobLog(n).map((l) => l.split(" ")[0]).join(",")])),
  lastWords: (events.filter((e) => e.kind === "text" && !e.sub).at(-1) || {}).text,
  pass,
};
fs.writeFileSync(path.join(RUN, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
const ok = Object.values(pass).every((v) => v === true);
say(ok ? "PARALLEL PASS" : "PARALLEL FAIL: " + Object.keys(pass).filter((k) => !pass[k]).join(", "));
process.exit(ok ? 0 : 1);
