# Kivi Talk

Talk out loud to the Claude Code session you are in. Voice for Claude Code, powered by OpenAI
GPT-Live.

Type `/talk`, press **Start talking** on the page that opens, and speak. A voice model
(OpenAI **gpt-live-1.2**, on your own OpenAI key) listens and talks back. Everything you ask for is
handed to **your Claude session**, which does the work with its own tools, in its own window,
under its own permission rules, and answers out loud.

> Kivi Talk is an independent project by Kivi Media. It is not affiliated with, endorsed by, or
> sponsored by Anthropic or OpenAI. Claude and Claude Code are trademarks of Anthropic, PBC. GPT is
> a trademark of OpenAI.

## Install

```
/plugin marketplace add kivimedia/kivi-talk
/plugin install kivi-talk@kivimedia
```

When the plugin is enabled, Claude Code asks for your **OpenAI API key** (masked, stored in your
system's secure storage). Skip it and the call page asks for it the first time instead. Those are
the only two places a key comes from: a key already set in your environment is never read.

Requires Node.js 20 or later on your PATH, and a desktop browser with a microphone
(Chrome, Edge, Firefox or Safari).

Works wherever Claude Code runs on your own computer: the terminal, the VS Code extension and the
Code tab of the Claude desktop app. The browser and Claude Code must be on the same machine (the
call page lives on `127.0.0.1`), so remote SSH sessions, WSL-without-a-Windows-browser and
cloud sandboxes are not supported.

## Use

```
/talk                     start a call
/talk the failing tests   start a call about something specific
```

The full name is `/kivi-talk:talk`. Installed it while VS Code (or another Claude Code window) was
already open? That window keeps its old command list: type `/reload-plugins` in its chat once, and
`/talk` appears. Sending `/talk` works even before that.

- Talk normally. Ask it to read, run, fix, explain, look things up: anything you would type.
  Everything you say goes to Claude, not just what the voice decides to pass on: if the voice
  answers something itself, the call page hands it to Claude anyway.
- Keep talking while it works. Quick requests Claude answers itself. A slower one goes to a
  background helper (a Claude Code subagent), so Claude is back listening right away and your next
  request does not wait. You can have several going at once: each shows as "working" on the page,
  with its own Stop button, and each answer says which request it belongs to. Requests that depend
  on each other (the same files, or one needs the other's result) still run one after the other.
- Claude shows you things, not just says them. Code, commands, file paths, links, tables, exact
  error text, screenshots and files appear on the call page's **On screen** card, with a Copy
  button for text. Pictures show on the card; PDFs and text files open in a new tab; anything
  else (Office files, archives, audio, video) is a Download link. Claude says the short version
  out loud and tells you the rest is on screen. Earlier entries stay one click away (Previous /
  Next).
- Show Claude things too: press **Attach**, drag files onto the page, or paste a screenshot. They
  go to Claude with your next request, typed or spoken, and Claude opens them with its own tools.
  Files alone are fine: press Send with an empty box. They are saved outside your project folder,
  so in Claude Code's default permission mode Claude's first look at one asks for your approval in
  its window (you hear a heads-up and the call page shows a banner).
- Stop a request: press **Stop** next to it in the list of open requests, or just say "stop" or
  "cancel" (Hebrew works too: "עצור", "בטל"). With several open, the button is the sure way to
  pick one: it stops that request and no other. A request still waiting in the queue is dropped.
  One that is being worked on is stopped as soon as Claude hears of it, and Claude tells you what,
  if anything, was already changed. Nothing is undone unless you ask.
- The plugin does not approve its own tools. In Claude Code's default permission mode it asks
  before Claude uses Kivi Talk's call tools (`call_start`, `call_next`, `call_say` and the
  others). Choose not to be asked again for each, or a call will wait for you at the screen.
- When one of Claude's own tools needs your permission, you hear a heads-up and the call page
  shows a banner. The approval itself is in Claude's window: the call cannot give it for you.
- Say **"bye"**, **"hang up"**, or press **End call**. Claude gets the whole conversation, with
  a list of what is still open, waits for the helpers that are still running and
  finishes anything left over in the session (asking you in the chat first before anything
  destructive or outward-facing), and reports what was done.
- You can also type a request on the call page, or type in Claude's window as usual.

## What it costs

- **OpenAI**: gpt-live-1.2 bills per minute while a call is live (about $0.05 a minute at the time
  of writing, so about $3 an hour). The call page shows the running estimate. Calls hang up by
  themselves after 5 quiet minutes and after 60 minutes in total.
- **Claude**: the work is done by your normal Claude Code session and counts like typed prompts.
  Background helpers count too, and several at once use your plan faster than one at a time.

## How it works

```
 you ── mic ──► call page (localhost) ── WebRTC ──► OpenAI gpt-live-1.2
                     ▲   │                               │
                     │   └── "the user asked X" ◄── delegation
                     │            │
                     │            ▼
                     │   local bridge (plugin MCP server) ──► call_next ──► your Claude session
                     │                                                          │ does the work
                     └──── answer spoken ◄── commentary ◄── call_say ◄──────────┘
```

- The plugin's MCP server starts a small web server on `127.0.0.1` only, on a random port. The
  call page opens through a one-time link and then holds a per-call secret in a cookie.
- Your OpenAI key never reaches the page. The page sends its WebRTC offer to the local server,
  which opens the session with OpenAI and hands back only the answer.
- Claude only learns what you said through the `call_next` tool, as a request it handles like a
  typed prompt. Files you attach ride along with that request as local paths Claude can open.
- The main session stays in `call_next`. Subagents share the session's MCP server, so a helper
  speaks its own result with `call_say` and the id of its request, even while the main session is
  blocked listening. A helper cannot run the call: the plugin's hook refuses it `call_next`,
  `call_start`, `call_end` and `call_instruct`.
- If a helper goes silent for a few minutes (it died, or ended without answering), `call_next`
  returns and tells the main session to check on it, so a request cannot hang without an answer.
- What Claude puts on screen, and files in both directions, travel only between the local bridge
  and the call page. The voice is told only that something is on screen or that you attached
  files, never what.

## Settings (optional, environment variables)

| Variable | Default | What it does |
|---|---|---|
| `TTC_VOICE` | OpenAI's default | Voice name for gpt-live-1.2 |
| `TTC_LANGUAGE` | match the user | Force a spoken language, e.g. `Hebrew` |
| `TTC_IDLE_MINUTES` | `5` | Hang up after this many quiet minutes |
| `TTC_MAX_MINUTES` | `60` | Hard limit on one call |
| `TTC_NO_BROWSER` | unset | `1` = print the call URL instead of opening a browser |
| `TTC_PLAYBACK_WEBHOOK_URL` | unset | An https address that gets a short post each time the voice starts and stops playing (for a meeting notetaker, see below) |
| `TTC_PLAYBACK_WEBHOOK_TOKEN` | unset | Sent as `Authorization: Bearer <token>` with each of those posts |
| `TTC_PLAYBACK_SPEAKER` | unset | Your name as the meeting shows it, sent with each post |

### Talking to Kivi Talk during a video meeting

If you talk to Kivi Talk with a Zoom or Meet call open, the voice goes out through your own meeting
audio, and a notetaker on that call will write Claude's words under your name. The playback signal
fixes that: set the three settings above (or put them in the plugin data folder's `config.json` as
`"playbackWebhook": { "url": "...", "token": "...", "speaker": "..." }`), and each time the voice
starts or stops the bridge posts `{"source":"kivi-talk","state":"start"|"end","call":"<call id>","at":<ms>,"speaker":"..."}`.
Only the timing goes out, never a word of what was said. Off unless you set it.

## Privacy and safety

Read [SECURITY.md](SECURITY.md). In short: your voice and whatever Claude says out loud go to
OpenAI; your files and Claude's work stay on your computer. Before anything destructive or
outward-facing, Claude shows the exact action on the call page and waits for you to click
**Approve**; a spoken "yes" is not enough, because anyone near the microphone could say it. Your
normal Claude Code permission rules still apply on top. When a tool needs approval, you hear a
heads-up, the call page shows a banner, and you approve or deny it in Claude's window.

What never leaves your computer: the **On screen** card (code, links, tables, anything Claude
shows you), files in both directions (what Claude shares with you and what you share with
Claude), and their file names. The voice model only hears that there is something on screen or
that you attached files, and on-screen content is not written to call transcripts either. Files
you share are saved in the plugin's data folder under
`uploads/<call id>/`, readable only by you (owner-only permissions on macOS and Linux), kept after
the call so Claude can finish working with them, and deleted automatically after 7 days (at the
start of a later call). What still goes to OpenAI: your speech, Claude's spoken answers, and the
text of your requests (with anything that looks like a key or password masked), so the voice can
follow the conversation.

## Releasing

Installed copies update only when `version` in `.claude-plugin/plugin.json` changes. Bump it (and
`package.json`, and `VERSION` in `server/bridge.mjs`) with every change meant to reach users.

## Develop

```
npm test                              # unit tests, no network
PUPPETEER_FROM=/path/with/puppeteer-core/package.json node test/e2e/run.mjs   # asks for a key
claude --plugin-dir .                 # try it without installing
```

The end-to-end test plays a spoken question into a headless Chrome fake microphone, runs a real
`claude -p` session with the plugin, and checks that the answer is spoken back. It uses a minute
or two of gpt-live-1.2. It asks you to paste an OpenAI key when it starts and keeps it only for
that run.

Two more need no OpenAI key. `node test/e2e/page_sim.mjs` drives the real call page in headless
Chrome against a simulated voice. `node test/e2e/parallel.mjs` runs a real `claude -p` session on
typed requests and checks several requests at once: a quick answer during a slow job, stopping one
of two, an approval click, and a job still running at hang-up. It uses your Claude plan.

## Licence

Apache License 2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE). The licence does not cover the
Kivi Talk or Kivi Media names.

## The call window

From 0.6.6 the call opens in its own small window, in its own browser profile, when Chrome, Edge or Chromium is installed.
Your everyday browser, with its tabs and extensions, is not involved: if it is slow or hangs, the call keeps going. The first
call of a session asks for the microphone in that window. Set `TTC_BROWSER=default` to keep the old behaviour (a tab in your
default browser), or `TTC_APP_BROWSER` to the path of another Chromium-family browser. The page also reports a sign of life
every two seconds, so a frozen page is written into the transcript and Claude is told the silence was a freeze.

