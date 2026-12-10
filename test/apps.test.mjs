import assert from "node:assert/strict";
import { test } from "node:test";
import { APPS, appOf } from "../src/sessions/apps.mjs";
import { LAYER_KINDS } from "../src/device/device.mjs";

test("every app defines everything the keys, status and setup use", () => {
  for (const [key, app] of Object.entries(APPS)) {
    assert.equal(typeof app.name, "string", `${key}.name`);
    assert.ok(LAYER_KINDS.includes(app.layer), `${key}.layer`);
    assert.equal(typeof app.firstEvent, "string", `${key}.firstEvent`);
    for (const method of ["focus", "open", "describeSelection", "describePlace"]) {
      assert.equal(typeof app[method], "function", `${key}.${method}`);
    }
  }
  assert.ok(Object.isFrozen(APPS));
});

test("only a known app counts, never an inherited property", () => {
  assert.equal(appOf({ app: "ghostty" }), APPS.ghostty);
  assert.equal(appOf({ app: "desktop" }), APPS.desktop);
  assert.equal(appOf({ app: "linuxWindowOnly" }), APPS.linuxWindowOnly);
  for (const app of [null, undefined, "", "tmux", "toString", "constructor", "__proto__", 1]) {
    assert.equal(appOf({ app }), null, String(app));
  }
  assert.equal(appOf(null), null);
});

test("status and key reports come from the session's app", () => {
  const owner = { tty: "ttys004" };
  assert.equal(APPS.iterm2.describeSelection({ owner }), "Selected ttys004 in iTerm2.");
  assert.equal(APPS.desktop.describeSelection({ owner }), "Selected a session in Claude Desktop.");
  assert.equal(APPS.terminal.describePlace({ tty: "ttys004" }), "ttys004");
  assert.equal(APPS.desktop.describePlace({ stopped: false }), "Claude Desktop");
  assert.equal(APPS.desktop.describePlace({ stopped: true }), "Claude Desktop (stopped)");
  assert.equal(APPS.linuxWindowOnly.describeSelection({ owner: { tty: "pts/7" } }), "Raised the terminal window for pts/7.");
  assert.equal(APPS.linuxWindowOnly.describePlace({ tty: "pts/7" }), "pts/7 (window only)");
});
