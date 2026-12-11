import assert from "node:assert/strict";
import { test } from "node:test";
import { hookEvent } from "../src/sessions/identify.mjs";
import { focusSession, newSession } from "../src/sessions/open-session.mjs";
import { Sessions } from "../src/sessions/sessions.mjs";

// These cover Linux apps, so they run as on Linux whichever system runs the tests.
function focusOnLinux(session, ownerLookup, execute) {
  return focusSession(session, ownerLookup, execute, "linux");
}

function openOnLinux(session, ownerLookup, execute) {
  return newSession(session, ownerLookup, execute, "linux");
}

const owner = { pid: 100, tty: "pts/7", started: "9113" };
const lookup = async () => owner;
const linux = { platform: "linux", windows: false };
const raw = { session_id: "session-1", hook_event_name: "SessionStart", cwd: "/project" };
const kitty = { KITTY_WINDOW_ID: "42", KITTY_LISTEN_ON: "unix:/tmp/kitty-1" };
const wezterm = { TERM_PROGRAM: "WezTerm", WEZTERM_PANE: "5", WEZTERM_UNIX_SOCKET: "/run/user/1000/wezterm/gui-sock-9" };
const konsole = { KONSOLE_DBUS_SERVICE: "org.kde.konsole-123", KONSOLE_DBUS_SESSION: "/Sessions/3", KONSOLE_DBUS_WINDOW: "/Windows/1" };
const ghostty = { TERM_PROGRAM: "ghostty", GHOSTTY_SURFACE_ID: "0x00000000000000ff" };

function session(env) {
  return hookEvent(raw, owner, env, 100, linux);
}

// The app and target a Linux session gets from its terminal's variables, or null when it shows lights only.
function detectOnLinux(env) {
  const { app, target = null } = session(env);
  if (!app) return null;
  return { app, target };
}

// Records each command and answers from a table keyed by any one of its arguments. Window raising
// after a tab is selected also runs through it, so terminalCalls leaves those commands out.
function recorder(replies = {}) {
  const calls = [];
  const execute = async (command, args, options) => {
    calls.push([command, ...args]);
    const key = Object.keys(replies).find((name) => [command, ...args].includes(name));
    let reply = "";
    if (key) reply = replies[key];
    if (reply instanceof Error) throw reply;
    return { stdout: reply, options };
  };
  const windowTools = new Set(["xdotool", "kdotool", "hyprctl", "swaymsg"]);
  const terminalCalls = () => calls.filter(([command, ...args]) => !windowTools.has(command) && !args.includes("--dest=org.gnome.Shell"));
  return { calls, execute, terminalCalls };
}

test("Linux sessions record their terminal and where in it they run", () => {
  assert.deepEqual(detectOnLinux(kitty), { app: "kitty", target: { window: "42", socket: "unix:/tmp/kitty-1" } });
  assert.deepEqual(detectOnLinux(wezterm), { app: "wezterm", target: { pane: "5", socket: wezterm.WEZTERM_UNIX_SOCKET } });
  assert.deepEqual(detectOnLinux(konsole), { app: "konsole", target: { service: "org.kde.konsole-123", window: "/Windows/1", session: "3" } });
  assert.equal(detectOnLinux({ ...konsole, KONSOLE_DBUS_SERVICE: "org.evil" }), null);
  assert.equal(detectOnLinux({ ...konsole, KONSOLE_DBUS_WINDOW: "/Windows/1; rm" }), null);
  assert.deepEqual(detectOnLinux(ghostty), { app: "ghostty", target: { surface: "255" } });
  assert.equal(detectOnLinux({ GHOSTTY_SURFACE_ID: "0xc156184a76cb329d" }).target.surface, "13931349205416882845");
  assert.equal(detectOnLinux({ GHOSTTY_SURFACE_ID: "0x0000000000000000" }), null);
  assert.equal(detectOnLinux({ GHOSTTY_SURFACE_ID: "0xff; rm -rf ~" }), null);
  // VTE terminals such as GNOME Terminal and Ptyxis tell the shell nothing that identifies its tab.
  assert.equal(detectOnLinux({ PTYXIS_VERSION: "50.1", VTE_VERSION: "8401" }), null);

  assert.deepEqual(session(kitty), { id: "session-1", event: "SessionStart", at: 100, owner, cwd: "/project", app: "kitty", target: { window: "42", socket: "unix:/tmp/kitty-1" } });
  assert.equal(session({ PTYXIS_VERSION: "50.1" }).app, null);
  assert.equal(hookEvent(raw, owner, { PTYXIS_VERSION: "50.1" }, 100, { platform: "linux", windows: true }).app, "linuxWindowOnly");
  // Inside tmux or screen the terminal's variables describe where the multiplexer started, so they're
  // ignored: tmux selects the session's pane instead (tmux.test.mjs), and screen shows lights only.
  assert.equal(session({ ...kitty, TMUX: "/tmp/tmux-1000/default,1,0", TMUX_PANE: "%1" }).app, "tmux");
  assert.equal(session({ ...kitty, STY: "1.screen" }).app, null);
  // Konsole and Ghostty's drivers are Linux only: on macOS Ghostty goes through AppleScript and Konsole
  // shows lights only. kitty and WezTerm work on both, and their variables win over an inherited TERM_PROGRAM.
  const darwin = { platform: "darwin", windows: false };
  const mac = hookEvent(raw, { ...owner, tty: "ttys007" }, ghostty, 100, darwin);
  assert.equal(mac.app, "ghostty");
  assert.equal("target" in mac, false);
  const macWezterm = hookEvent(raw, { ...owner, tty: "ttys007" }, wezterm, 100, darwin);
  assert.equal(macWezterm.app, "wezterm");
  assert.deepEqual(macWezterm.target, { pane: "5", socket: wezterm.WEZTERM_UNIX_SOCKET });
  assert.equal(hookEvent(raw, { ...owner, tty: "ttys007" }, konsole, 100, darwin).app, null);
  const macKitty = hookEvent(raw, { ...owner, tty: "ttys007" }, { ...kitty, TERM_PROGRAM: "Apple_Terminal" }, 100, darwin);
  assert.equal(macKitty.app, "kitty");
  assert.deepEqual(macKitty.target, { window: "42", socket: "unix:/tmp/kitty-1" });

  const sessions = new Sessions();
  sessions.receive(session(konsole));
  assert.deepEqual(sessions.items.get("session-1").target, { service: "org.kde.konsole-123", window: "/Windows/1", session: "3" });
});

test("each terminal selects the session's tab through its own interface", async () => {
  const { execute, terminalCalls } = recorder();
  for (const env of [kitty, wezterm, konsole, ghostty]) await focusOnLinux(session(env), lookup, execute);
  assert.deepEqual(terminalCalls(), [
    ["kitty", "@", "--to", "unix:/tmp/kitty-1", "focus-window", "--match", "id:42"],
    ["wezterm", "cli", "activate-pane", "--pane-id", "5"],
    ["dbus-send", "--session", "--print-reply", "--dest=org.kde.konsole-123", "/Windows/1",
      "org.kde.konsole.Window.setCurrentSession", "int32:3"],
    ["gdbus", "call", "--session", "--dest", "com.mitchellh.ghostty", "--object-path", "/com/mitchellh/ghostty",
      "--method", "org.gtk.Actions.Activate", "present-surface", "[<uint64 255>]", "{}"],
  ]);
});

test("a closed session, a missing command or kitty without remote control explain what to do", async () => {
  const { calls, execute } = recorder();
  await assert.rejects(focusOnLinux(session(kitty), async () => ({ ...owner, started: "1" }), execute), /closed/);
  await assert.rejects(openOnLinux(session(kitty), async () => ({ ...owner, started: "1" }), execute), /Select an active/);
  assert.deepEqual(calls, []);
  await assert.rejects(focusOnLinux(session({ KITTY_WINDOW_ID: "42" }), lookup, execute), /allow_remote_control and listen_on/);
  const absent = Object.assign(new Error("spawn wezterm ENOENT"), { code: "ENOENT" });
  await assert.rejects(focusOnLinux(session(wezterm), lookup, recorder({ wezterm: absent }).execute), /The WezTerm command was not found/);
  await assert.rejects(openOnLinux({ ...session(kitty), cwd: null }, lookup, execute), /Select an active/);
});

test("WezTerm commands reach the session's own WezTerm instance", async () => {
  const seen = [];
  const execute = async (command, args, options) => {
    seen.push(options.env.WEZTERM_UNIX_SOCKET);
    return { stdout: "9\n" };
  };
  await openOnLinux(session(wezterm), lookup, execute);
  assert.deepEqual(seen, [wezterm.WEZTERM_UNIX_SOCKET, wezterm.WEZTERM_UNIX_SOCKET]);
});

test("New Chat opens a tab next to the selected session and starts claude in it", async () => {
  const { calls, execute } = recorder({ launch: "43\n", spawn: "6\n", "org.kde.konsole.Window.newSession": "   int32 8\n" });
  for (const env of [kitty, wezterm, konsole]) await openOnLinux(session(env), lookup, execute);
  assert.deepEqual(calls, [
    ["kitty", "@", "--to", "unix:/tmp/kitty-1", "launch", "--type=tab", "--match", "window_id:42", "--cwd=/project"],
    ["kitty", "@", "--to", "unix:/tmp/kitty-1", "send-text", "--match", "id:43", "claude\\r"],
    ["wezterm", "cli", "spawn", "--pane-id", "5", "--cwd", "/project"],
    ["wezterm", "cli", "send-text", "--pane-id", "6", "--no-paste", "claude\r"],
    ["dbus-send", "--session", "--print-reply", "--dest=org.kde.konsole-123", "/Windows/1", "org.kde.konsole.Window.newSession", "string:", "string:/project"],
    ["dbus-send", "--session", "--print-reply", "--dest=org.kde.konsole-123", "/Sessions/8", "org.kde.konsole.Session.runCommand", "string:claude"],
  ]);
  // Konsole 25.12 and later refuse runCommand while its security setting is off; other failures keep their own error.
  const accessDenied = Object.assign(new Error("Command failed: dbus-send"), {
    stderr: "Error org.freedesktop.DBus.Error.AccessDenied: Security sensitive DBus API is disabled in the settings",
  });
  const refused = recorder({ "org.kde.konsole.Window.newSession": "   int32 8\n", "org.kde.konsole.Session.runCommand": accessDenied });
  await assert.rejects(openOnLinux(session(konsole), lookup, refused.execute), /Enable the security sensitive parts of the DBus API/);
  const timedOut = Object.assign(new Error("Command failed: dbus-send"), { killed: true, signal: "SIGTERM" });
  const slow = recorder({ "org.kde.konsole.Window.newSession": "   int32 8\n", "org.kde.konsole.Session.runCommand": timedOut });
  await assert.rejects(openOnLinux(session(konsole), lookup, slow.execute), (error) => error === timedOut);
});

test("New Chat in Ghostty opens a tab beside the session's surface", async () => {
  const { calls, execute } = recorder();
  const shell = process.env.SHELL;
  process.env.SHELL = "/bin/bash";
  try {
    await openOnLinux({ ...session(ghostty), cwd: "/it's \\ here" }, lookup, execute);
  } finally {
    if (shell === undefined) delete process.env.SHELL;
    else process.env.SHELL = shell;
  }
  assert.equal(calls[0][9], "new-tab");
  assert.equal(calls[0][10], "[<(uint64 255, ['--working-directory=/it\\'s \\\\ here', '-e', '/bin/bash', '-lic', "
    + "'cd -- \"$1\" && claude; exec \"$0\" -l', '/bin/bash', '/it\\'s \\\\ here'])>]");
});

test("a key report names the Linux terminal the session was selected in", async () => {
  const { createKeys } = await import("../src/helper/keys.mjs");
  const reports = [];
  const slots = [{ id: "s1", app: "ghostty", owner }, null, null, null, null, null];
  const keys = createKeys({
    sessions: { slots: () => slots, items: new Map([["s1", slots[0]]]), selectedId: null },
    refresh: () => {}, report: (message) => reports.push(message), onActivity: () => {}, isStopped: () => false,
    focus: async () => {}, openNew: async () => {},
  });
  keys.handle({ identifier: "claude.agent.1", action: "click" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(reports, ["Selected pts/7 in Ghostty."]);
});

test("kitty on macOS runs the app's own kitty and then brings kitty forward", async () => {
  const { calls, execute } = recorder({ launch: "43\n" });
  const macSession = { ...session(kitty), owner: { ...owner, tty: "ttys007" } };
  const macLookup = async () => macSession.owner;
  await focusSession(macSession, macLookup, execute, "darwin");
  await newSession(macSession, macLookup, execute, "darwin");
  const kittyApp = "/Applications/kitty.app/Contents/MacOS/kitty";
  assert.deepEqual(calls, [
    [kittyApp, "@", "--to", "unix:/tmp/kitty-1", "focus-window", "--match", "id:42"],
    ["/usr/bin/open", "-b", "net.kovidgoyal.kitty"],
    [kittyApp, "@", "--to", "unix:/tmp/kitty-1", "launch", "--type=tab", "--match", "window_id:42", "--cwd=/project"],
    [kittyApp, "@", "--to", "unix:/tmp/kitty-1", "send-text", "--match", "id:43", "claude\\r"],
  ]);
  await assert.rejects(focusSession({ ...macSession, target: { window: "42", socket: null } }, macLookup, execute, "darwin"),
    /allow_remote_control and listen_on/);
});

test("WezTerm on macOS runs the app's own wezterm and then brings WezTerm forward", async () => {
  const calls = [];
  const execute = async (command, args, options) => {
    calls.push([command, ...args, options.env?.WEZTERM_UNIX_SOCKET]);
    return { stdout: "6\n" };
  };
  const macSession = { ...session(wezterm), owner: { ...owner, tty: "ttys007" } };
  const macLookup = async () => macSession.owner;
  await focusSession(macSession, macLookup, execute, "darwin");
  await newSession(macSession, macLookup, execute, "darwin");
  const weztermApp = "/Applications/WezTerm.app/Contents/MacOS/wezterm";
  const socket = wezterm.WEZTERM_UNIX_SOCKET;
  assert.deepEqual(calls, [
    [weztermApp, "cli", "activate-pane", "--pane-id", "5", socket],
    ["/usr/bin/open", "-b", "com.github.wez.wezterm", undefined],
    [weztermApp, "cli", "spawn", "--pane-id", "5", "--cwd", "/project", socket],
    [weztermApp, "cli", "send-text", "--pane-id", "6", "--no-paste", "claude\r", socket],
  ]);
});

test("when the tab can't be selected the window still comes forward, and the key says why", async () => {
  // kitty without listen_on on macOS: kitty is activated, and the error names the settings to add.
  const { calls, execute } = recorder();
  const macSession = { ...session({ KITTY_WINDOW_ID: "42" }), owner: { ...owner, tty: "ttys007" } };
  const macLookup = async () => macSession.owner;
  await assert.rejects(focusSession(macSession, macLookup, execute, "darwin"),
    /^Error: Brought kitty forward without selecting the session's tab\. Set allow_remote_control and listen_on/);
  assert.deepEqual(calls, [["/usr/bin/open", "-b", "net.kovidgoyal.kitty"]]);

  // When raising fails too, the key reports why the tab couldn't be selected.
  const failing = async (command) => {
    if (command === "/usr/bin/open") throw new Error("open failed");
    return { stdout: "" };
  };
  await assert.rejects(focusSession(macSession, macLookup, failing, "darwin"), /^Error: Set allow_remote_control and listen_on/);
});

test("a session without a recorded target asks for another prompt instead of crashing", async () => {
  const { execute } = recorder();
  const macSession = { owner: { ...owner, tty: "ttys007" }, app: "kitty", cwd: "/project" };
  const macLookup = async () => macSession.owner;
  await assert.rejects(focusSession(macSession, macLookup, execute, "darwin"), /Send a prompt in it, then try again/);
  await assert.rejects(newSession(macSession, macLookup, execute, "darwin"), /Send a prompt in it, then try again/);
});
