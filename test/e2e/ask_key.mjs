import fs from "node:fs";
import path from "node:path";

/* The two end-to-end runs that open a real voice session ask for the key: paste it at the prompt
 * (it is not shown), or pipe it in. It is held in memory for that run only. */
export async function askKey() {
  const { stdin, stderr } = process;
  if (stdin.isTTY) { stderr.write("Paste an OpenAI API key for this run, then Enter (it is not shown): "); stdin.setRawMode(true); }
  stdin.setEncoding("utf8");
  let got = "";
  for await (const chunk of stdin) {
    if (chunk.includes("\u0003")) { stderr.write("\n"); process.exit(130); }
    got += chunk;
    if (/[\r\n]/.test(got)) break;
  }
  if (stdin.isTTY) { stdin.setRawMode(false); stderr.write("\n"); }
  return got.split(/[\r\n]/)[0].trim();
}

/* Hands the key to the run's plugin the way the call page does when a user pastes one: in the
 * config.json of this run's own data folder. The file is removed when the run ends. */
export function giveKey(dataDir, key) {
  const file = path.join(dataDir, "config.json");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ openai_api_key: key }), { mode: 0o600 });
  process.on("exit", () => { try { fs.unlinkSync(file); } catch {} });
  for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(130));
}
