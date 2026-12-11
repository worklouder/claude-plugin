import assert from "node:assert/strict";
import { test } from "node:test";
import { APPS, appOf, findSessionActions } from "../src/sessions/apps.mjs";
import { LAYER_KINDS } from "../src/device/device.mjs";

test("every app defines everything the keys, status and setup use", () => {
  for (const [key, app] of Object.entries(APPS)) {
    assert.equal(typeof app.name, "string", `${key}.name`);
    assert.ok(LAYER_KINDS.includes(app.layer), `${key}.layer`);
    assert.equal(typeof app.firstEvent, "string", `${key}.firstEvent`);
    for (const method of ["describeSelection", "describePlace"]) {
      assert.equal(typeof app[method], "function", `${key}.${method}`);
    }
    const platforms = Object.entries(app.platforms);
    assert.ok(platforms.length > 0, `${key}.platforms`);
    for (const [platform, actions] of platforms) {
      assert.ok(["darwin", "linux"].includes(platform), `${key}.platforms.${platform}`);
      assert.equal(typeof actions.focus, "function", `${key}.platforms.${platform}.focus`);
      assert.equal(typeof actions.open, "function", `${key}.platforms.${platform}.open`);
    }
  }
  assert.ok(Object.isFrozen(APPS));
});

test("only a known app counts, never an inherited property", () => {
  assert.equal(appOf({ app: "ghostty" }), APPS.ghostty);
  assert.equal(appOf({ app: "desktop" }), APPS.desktop);
  assert.equal(appOf({ app: "linuxWindowOnly" }), APPS.linuxWindowOnly);
  for (const app of [null, undefined, "", "screen", "toString", "constructor", "__proto__", 1]) {
    assert.equal(appOf({ app }), null, String(app));
    assert.equal(findSessionActions({ app }, "darwin"), null, String(app));
  }
  assert.equal(appOf(null), null);
});

test("a key can only use an app the plugin reaches on this platform", () => {
  // One key per app: Ghostty is reached through AppleScript on macOS and through its GTK actions on Linux.
  const onMac = findSessionActions({ app: "ghostty" }, "darwin");
  const onLinux = findSessionActions({ app: "ghostty" }, "linux");
  assert.equal(onMac.name, "Ghostty");
  assert.equal(onMac.focus, APPS.ghostty.platforms.darwin.focus);
  assert.equal(onLinux.focus, APPS.ghostty.platforms.linux.focus);
  assert.notEqual(onMac.focus, onLinux.focus);
  assert.equal(findSessionActions({ app: "kitty" }, "linux").name, "kitty");
  for (const [app, platform] of [["konsole", "darwin"], ["iterm2", "linux"], ["desktop", "linux"], ["linuxWindowOnly", "darwin"], ["ghostty", "win32"]]) {
    assert.equal(findSessionActions({ app }, platform), null, `${app} on ${platform}`);
  }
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
