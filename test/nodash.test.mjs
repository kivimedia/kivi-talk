import { test } from "node:test";
import assert from "node:assert/strict";
import { nodash, voiceInstructions } from "../server/bridge.mjs";

test("nodash turns em and en dashes into a plain hyphen", () => {
  assert.equal(nodash("Sure — on it"), "Sure - on it");
  assert.equal(nodash("pages 3–5"), "pages 3 - 5");
  assert.equal(nodash("word—word"), "word - word");
  assert.equal(nodash("a plain - hyphen stays"), "a plain - hyphen stays");
  assert.equal(nodash(null), "");
  assert.doesNotMatch(nodash("x — y – z"), /[—–]/);
});

test("the voice is told never to use em or en dashes", () => {
  assert.match(voiceInstructions(""), /Never use em dashes or en dashes/);
});
