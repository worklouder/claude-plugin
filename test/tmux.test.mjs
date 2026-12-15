import assert from "node:assert/strict";
import { test } from "node:test";
import { createTmuxAttach, createTmuxClientFocus } from "../src/sessions/apps.mjs";
import {
  createTmuxDriver, detectTmux, findTmuxCommand, parseClients, parsePane, parsePsEnvironment, parseTmuxEnvironment,
} from "../src/sessions/drivers/tmux.mjs";
import { hookEvent } from "../src/sessions/identify.mjs";
import { focusSession, newSession } from "../src/sessions/open-session.mjs";

const PANE_FORMAT = "#{session_id} #{session_group} #{window_id} #{pane_tty}";
const owner = { pid: 100, tty: "ttys004", started: "Fri Dec 11 08:00:00 2026" };
const clientOwner = { pid: 502, tty: "ttys002", started: "Fri Dec 11 09:00:00 2026" };
// The session's process, and the tmux client's process in the terminal's tab.
const lookup = async (pid) => (pid === clientOwner.pid ? clientOwner : owner);
const raw = { session_id: "session-1", hook_event_name: "SessionStart", cwd: "/project" };
const tmuxEnv = { TMUX: "/tmp/tmux-501/default,321,0", TMUX_PANE: "%4" };
const session = { owner, cwd: "/project", app: "tmux", target: { socket: "/tmp/tmux-501/default", pane: "%4" } };
const findTmux = async () => "tmux";
// The session's pane: in tmux session $2, outside any group, in window @1, on the session's TTY.
const pane = { [PANE_FORMAT]: "$2  @1 /dev/ttys004\n" };

// Records each command and answers from a table keyed by any one of its arguments, trying the keys
// in order.
function recorder(replies = {}) {
  const calls = [];
  const execute = async (command, args) => {
    calls.push([command, ...args]);
    const key = Object.keys(replies).find((name) => [command, ...args].includes(name));
    let reply = "";
    if (key) reply = replies[key];
    if (reply instanceof Error) throw reply;
    return { stdout: reply };
  };
  const tmuxCalls = () => calls.filter(([command]) => command === "tmux").map((call) => call.slice(3).join(" "));
  return { calls, execute, tmuxCalls };
}

function focusWith(platform, replies, focused = session) {
  const recorded = recorder(replies);
  const driver = createTmuxDriver(platform,
    { focusClient: createTmuxClientFocus(platform), attachInTerminal: createTmuxAttach(platform) }, findTmux);
  const done = driver.focus(focused, { name: "tmux", ownerLookup: lookup, execute: recorded.execute });
  return { ...recorded, done };
}

test("tmux sessions record their server and pane on macOS and Linux", () => {
  assert.deepEqual(detectTmux(tmuxEnv), session.target);
  assert.equal(detectTmux({ TMUX: "relative,1,0", TMUX_PANE: "%4" }), null);
  assert.equal(detectTmux({ TMUX: tmuxEnv.TMUX, TMUX_PANE: "4; rm" }), null);
  assert.equal(detectTmux({ TMUX: tmuxEnv.TMUX }), null);

  for (const host of [{ platform: "linux", windows: true }, { platform: "darwin", windows: false }]) {
    // The outer terminal's variables describe where tmux started, so tmux wins over them.
    const event = hookEvent(raw, owner, { ...tmuxEnv, KITTY_WINDOW_ID: "1", TERM_PROGRAM: "iTerm.app" }, 100, host);
    assert.equal(event.app, "tmux", host.platform);
    assert.deepEqual(event.target, session.target);
    assert.equal(hookEvent(raw, owner, { TMUX: tmuxEnv.TMUX }, 100, host).app, null);
    // tmux inside GNU screen: the pane can still be selected. screen alone shows lights only.
    assert.equal(hookEvent(raw, owner, { ...tmuxEnv, STY: "1.screen" }, 100, host).app, "tmux");
    assert.equal(hookEvent(raw, owner, { STY: "1.screen" }, 100, host).app, null);
  }
});

test("tmux panes and clients are parsed, with an empty group kept in place", () => {
  assert.deepEqual(parsePane("$2  @1 /dev/ttys004\n"), { session: "$2", group: "", window: "@1", tty: "/dev/ttys004" });
  assert.deepEqual(parsePane("$2 work @1 /dev/pts/7\n"), { session: "$2", group: "work", window: "@1", tty: "/dev/pts/7" });
  assert.deepEqual(parseClients("10 501 0 $1  /dev/pts/1\n20 502 1 $2 work /dev/pts/2\n"), [
    { activity: 20, pid: 502, controlMode: true, session: "$2", group: "work", tty: "/dev/pts/2" },
    { activity: 10, pid: 501, controlMode: false, session: "$1", group: "", tty: "/dev/pts/1" },
  ]);
  assert.deepEqual(parseClients(""), []);
});

test("macOS reads a tmux client's environment from ps, after removing its command line", () => {
  const command = "tmux new -e TERM_PROGRAM=fake -s a\n";
  const withEnvironment = "tmux new -e TERM_PROGRAM=fake -s a TERM_PROGRAM=iTerm.app HOME=/Users/me ITERM_PROFILE=My Profile\n";
  assert.deepEqual(parsePsEnvironment(withEnvironment, command),
    { TERM_PROGRAM: "iTerm.app", HOME: "/Users/me", ITERM_PROFILE: "My Profile" });
  // The process changed between the two reads, or ps printed nothing.
  assert.equal(parsePsEnvironment("other TERM_PROGRAM=x\n", command), null);
  assert.equal(parsePsEnvironment("", ""), null);
});

test("macOS finds tmux where Homebrew and MacPorts install it, because the helper may lack their PATH", async () => {
  assert.equal(await findTmuxCommand("darwin", async (path) => path === "/usr/local/bin/tmux"), "/usr/local/bin/tmux");
  assert.equal(await findTmuxCommand("darwin", async () => false), "tmux");
  assert.equal(await findTmuxCommand("linux", async () => true), "tmux");
});

test("a tmux key selects the pane, moving a client to it only when none shows it", async () => {
  const attached = focusWith("darwin", { ...pane, "list-clients": "10 501 0 $1  /dev/ttys001\n20 502 0 $2  /dev/ttys002\n" });
  await attached.done;
  assert.deepEqual(attached.calls[0].slice(0, 3), ["tmux", "-S", "/tmp/tmux-501/default"]);
  assert.deepEqual(attached.tmuxCalls().slice(2), ["select-window -t $2:@1", "select-pane -t %4"]);

  const elsewhere = focusWith("darwin", { ...pane, "list-clients": "10 501 0 $1  /dev/ttys001\n30 503 0 $3  /dev/ttys003\n" });
  await elsewhere.done;
  assert.equal(elsewhere.tmuxCalls().at(-1), "switch-client -c /dev/ttys003 -t $2");


  const absent = Object.assign(new Error("spawn tmux ENOENT"), { code: "ENOENT" });
  await assert.rejects(focusWith("darwin", { tmux: absent }).done, /tmux command was not found/);
  await assert.rejects(focusSession(session, async () => ({ ...owner, started: "1" }), recorder().execute, "darwin"), /closed/);
});

test("a program started from a tmux shell, but running elsewhere, isn't taken for the pane", async () => {
  // claude runs in a kitty window started from pane %4, so its TTY isn't the pane's.
  const outside = focusWith("darwin", { [PANE_FORMAT]: "$2  @1 /dev/ttys009\n" });
  await assert.rejects(outside.done, /doesn't run in the tmux pane/);
  assert.deepEqual(outside.tmuxCalls(), [`display-message -p -t %4 ${PANE_FORMAT}`]);
});

test("a client showing the pane through another session in its group is used as it is", async () => {
  const grouped = focusWith("darwin", {
    [PANE_FORMAT]: "$1 work @1 /dev/ttys004\n",
    "list-clients": "30 503 0 $3  /dev/ttys003\n20 502 0 $2 work /dev/ttys002\n",
  });
  await grouped.done;
  // The window is selected in the session that client shows, and no client is switched.
  assert.deepEqual(grouped.tmuxCalls().slice(2), ["select-window -t $2:@1", "select-pane -t %4"]);
});

test("a recorded tmux session without its server and pane asks for a prompt", async () => {
  await assert.rejects(focusWith("darwin", pane, { ...session, target: undefined }).done, /didn't record where this session is in tmux/);
  const driver = createTmuxDriver("darwin", { focusClient: async () => {} }, findTmux);
  await assert.rejects(driver.open({ ...session, target: { pane: "%4" } }, { ownerLookup: lookup, execute: recorder().execute }),
    /didn't record where this session is in tmux/);
});

test("on macOS the terminal around the tmux client selects the client's tab by its TTY", async () => {
  const shown = { ...pane, "list-clients": "20 502 0 $2  /dev/ttys002\n" };
  const iterm = focusWith("darwin", { ...shown, "-E": "tmux attach TERM_PROGRAM=iTerm.app\n", "command=": "tmux attach\n" });
  await iterm.done;
  const reads = iterm.calls.filter(([command]) => command === "/bin/ps").map((call) => call.slice(1).join(" "));
  assert.deepEqual(reads, ["-ww -p 502 -o command=", "-E -ww -p 502 -o command="]);
  const script = iterm.calls.find(([command]) => command === "/usr/bin/osascript");
  assert.equal(script.at(-1), "/dev/ttys002");

  // A terminal the plugin doesn't know: the pane is selected, and nothing else runs.
  const unknown = focusWith("darwin", { ...shown, "-E": "tmux attach TERM_PROGRAM=Alacritty\n", "command=": "tmux attach\n" });
  await unknown.done;
  assert.ok(unknown.calls.every(([command]) => command === "tmux" || command === "/bin/ps"));
});

test("iTerm2's tmux integration activates iTerm2 instead of selecting its gateway tab", async () => {
  // A normal client and a control-mode client both show the session: the normal one is preferred.
  const both = focusWith("darwin", { ...pane, "list-clients": "30 503 1 $2  /dev/ttys003\n20 502 0 $2  /dev/ttys002\n",
    "-E": "tmux attach TERM_PROGRAM=iTerm.app\n", "command=": "tmux attach\n" });
  await both.done;
  assert.equal(both.calls.find(([command]) => command === "/usr/bin/osascript").at(-1), "/dev/ttys002");

  const control = focusWith("darwin", { ...pane, "list-clients": "30 502 1 $2  /dev/ttys002\n",
    "-E": "tmux -CC attach TERM_PROGRAM=iTerm.app\n", "command=": "tmux -CC attach\n" });
  await control.done;
  assert.ok(!control.calls.some(([command]) => command === "/usr/bin/osascript"));
  assert.deepEqual(control.calls.at(-1), ["/usr/bin/open", "-b", "com.googlecode.iterm2"]);
});

test("on Linux the terminal around the tmux client selects the client's tab, then raises its window", async () => {
  const { calls, execute } = recorder();
  const focusClient = createTmuxClientFocus("linux");
  // Raising the window afterwards reads /proc, which may not exist where the tests run, so only the tab matters here.
  await focusClient({ owner: clientOwner, environment: { KITTY_WINDOW_ID: "9", KITTY_LISTEN_ON: "unix:@kitty" } },
    { name: "tmux", ownerLookup: lookup, execute }).catch(() => {});
  assert.ok(calls.some((call) => call.join(" ") === "kitty @ --to unix:@kitty focus-window --match id:9"));

  // A client inside another tmux isn't followed further.
  const nested = recorder();
  await createTmuxClientFocus("linux")({ owner: clientOwner, environment: tmuxEnv }, { ownerLookup: lookup, execute: nested.execute });
  assert.deepEqual(nested.calls, []);
});

test("a terminal that can't come forward is reported after the pane is selected", async () => {
  // Opening a new window fails too, so the terminal's own failure is reported.
  const failing = createTmuxDriver("darwin", { focusClient: async () => {
    throw new Error("Allow the helper to control iTerm2.");
  }, attachInTerminal: async () => {
    throw new Error("Terminal is not allowed either.");
  } }, findTmux);
  const { execute, tmuxCalls } = recorder({ ...pane, "list-clients": "20 502 0 $2  /dev/ttys002\n",
    "-E": "tmux attach TERM_PROGRAM=iTerm.app", "command=": "tmux attach" });
  await assert.rejects(failing.focus(session, { ownerLookup: lookup, execute }), /Selected the session's tmux pane, but its terminal didn't come forward\. Allow/);
  assert.ok(tmuxCalls().includes("select-pane -t %4"));
});

test("New Chat opens a tmux window next to the session's window and starts claude in it", async () => {
  for (const platform of ["darwin", "linux"]) {
    const { tmuxCalls, execute } = recorder({ "#{window_id}": "@3\n", "new-window": "%9\n" });
    await createTmuxDriver(platform, { focusClient: async () => {} }, findTmux).open(session, { ownerLookup: lookup, execute });
    assert.deepEqual(tmuxCalls(), [
      "display-message -p -t %4 #{window_id}",
      "new-window -a -t @3 -c /project -P -F #{pane_id}",
      "send-keys -t %9 claude Enter",
    ]);
  }
  await assert.rejects(newSession({ ...session, cwd: null }, lookup, recorder().execute, "darwin"), /Select an active/);
});

test("tmux's own environment is parsed, leaving out variables it removes", () => {
  assert.deepEqual(parseTmuxEnvironment("TERM_PROGRAM=ghostty\n-DISPLAY\nEMPTY=\nPATH=/a=b:/c\n"),
    { TERM_PROGRAM: "ghostty", EMPTY: "", PATH: "/a=b:/c" });
  assert.deepEqual(parseTmuxEnvironment(""), {});
});

// No client attached: show-environment -g answers with the environment tmux started with.
function detachedWith(platform, environment, extra = {}) {
  return focusWith(platform, { ...pane, "list-clients": "", "show-environment": environment, "#{session_name}": "work\n", ...extra });
}

const ATTACH = ["tmux", "-S", "/tmp/tmux-501/default", "attach-session", "-t", "$2"];

test("with no terminal attached, a tmux key opens a window in the terminal tmux started from", async () => {
  const ghostty = detachedWith("darwin", "TERM_PROGRAM=ghostty\nGHOSTTY_SURFACE_ID=0x3caf4c81ec559d78\n");
  await ghostty.done;
  // The pane is selected first, so attaching lands on it.
  assert.ok(ghostty.tmuxCalls().includes("select-pane -t %4"));
  const script = ghostty.calls.find(([command]) => command === "/usr/bin/osascript");
  assert.match(script[2], /tell application "Ghostty"/);
  assert.equal(script[3], "'tmux' '-S' '/tmp/tmux-501/default' 'attach-session' '-t' '$2'");

  // A terminal macOS can't open a window in falls back to Terminal, which every Mac has.
  const unknown = detachedWith("darwin", "TERM_PROGRAM=Alacritty\n");
  await unknown.done;
  assert.match(unknown.calls.find(([command]) => command === "/usr/bin/osascript")[2], /tell application "Terminal"/);

  // kitty and WezTerm open the window through their own interface, then come forward.
  const kitty = detachedWith("darwin", "KITTY_WINDOW_ID=3\nKITTY_LISTEN_ON=unix:/tmp/kitty\n");
  await kitty.done;
  assert.deepEqual(kitty.calls.at(-2),
    ["/Applications/kitty.app/Contents/MacOS/kitty", "@", "--to", "unix:/tmp/kitty", "launch", "--type=os-window", ...ATTACH]);
  assert.deepEqual(kitty.calls.at(-1), ["/usr/bin/open", "-b", "net.kovidgoyal.kitty"]);

  const wezterm = detachedWith("linux", "WEZTERM_PANE=2\nWEZTERM_UNIX_SOCKET=/tmp/wez\n");
  await wezterm.done;
  assert.deepEqual(wezterm.calls.at(-1), ["wezterm", "cli", "spawn", "--new-window", "--", ...ATTACH]);
});

test("a tmux key that can't open a window says how to attach", async () => {
  // Linux has no default terminal to fall back to.
  const linux = detachedWith("linux", "TERM=xterm-256color\n");
  await assert.rejects(linux.done, /No terminal shows this tmux session\. Run `tmux attach -t work` to show it\. The plugin can't open/);
  assert.ok(linux.tmuxCalls().includes("select-pane -t %4"));

  const failure = Object.assign(new Error("Command failed"), { stderr: "execution error: Not authorized (-1743)" });
  const denied = detachedWith("darwin", "TERM_PROGRAM=ghostty\n", { "/usr/bin/osascript": failure });
  await assert.rejects(denied.done, /Run `tmux attach -t work` to show it\. Allow the helper to control Ghostty/);
});

test("a client tmux still lists after its window closed is replaced by a new window", async () => {
  const shown = { ...pane, "list-clients": "20 502 0 $2  /dev/ttys002\n", "show-environment": "TERM_PROGRAM=ghostty\n" };
  const opened = [];
  const attachInTerminal = async ({ argv }) => {
    opened.push(argv);
  };

  // The client's tab is gone, so Ghostty can't select it.
  const gone = recorder({ ...shown, "-E": "tmux attach TERM_PROGRAM=ghostty\n", "command=": "tmux attach\n" });
  const focusClient = async () => {
    throw new Error("Could not activate the Claude Code session in Ghostty.");
  };
  await createTmuxDriver("darwin", { focusClient, attachInTerminal }, findTmux)
    .focus(session, { ownerLookup: lookup, execute: gone.execute });
  assert.deepEqual(opened, [ATTACH]);

  // The client has exited.
  const exited = recorder(shown);
  const onlySession = async (pid) => (pid === owner.pid ? owner : null);
  await createTmuxDriver("darwin", { focusClient: async () => assert.fail("no client to focus"), attachInTerminal }, findTmux)
    .focus(session, { ownerLookup: onlySession, execute: exited.execute });
  assert.deepEqual(opened, [ATTACH, ATTACH]);
});
