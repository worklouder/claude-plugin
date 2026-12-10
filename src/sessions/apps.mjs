// Every app a Claude Code session can run in, and what the plugin does for each: its name, how an
// Agent Key brings a session forward, how New Chat opens a new one, and what status and key reports say.
// A session's app is one of these keys, or null when the session shows lights only (see identify.mjs).
//
// Each app has:
//   name                         shown in errors and reports
//   layer                        the device layer setup offers for it: "cli" or "desktop"
//   firstEvent                   the hook event that opens first-run setup for it
//   focus(session, tools)        brings the session forward; tools is { ownerLookup, execute }
//   open(session, tools)         opens a new session next to it (New Chat)
//   describeSelection(session)   what the key reports after focus
//   describePlace(slot)          where /worklouder:status says the session runs
import { focusDesktopSession, newDesktopSession } from "./desktop.mjs";
import { focusLinuxTerminal, openLinuxTerminal } from "./linux-terminals.mjs";
import { focusTerminalSession, newTerminalSession } from "./terminals.mjs";
import { raiseSessionWindow } from "./windows.mjs";

// Terminal, iTerm2 and Ghostty work the same way: AppleScript finds the tab by its TTY.
function terminalApp(name) {
  return {
    name,
    layer: "cli",
    firstEvent: "SessionStart",
    focus: (session, tools) => focusTerminalSession(session, { ...tools, name }),
    open: (session, tools) => newTerminalSession(session, { ...tools, name }),
    describeSelection: (session) => `Selected ${session.owner.tty} in ${name}.`,
    describePlace: (slot) => slot.tty,
  };
}

const desktopApp = {
  name: "Claude Desktop",
  layer: "desktop",
  // Claude Desktop starts spare sessions when it launches, so a desktop session's first event is its
  // first prompt, not SessionStart.
  firstEvent: "UserPromptSubmit",
  focus: (session, { execute }) => focusDesktopSession(session, execute),
  open: (session, { execute }) => newDesktopSession(session, execute),
  describeSelection: () => "Selected a session in Claude Desktop.",
  describePlace: (slot) => {
    if (slot.stopped) return "Claude Desktop (stopped)";
    return "Claude Desktop";
  },
};

// Linux: the session's terminal window comes forward, but not a tab inside it (windows.mjs). Any
// terminal on a desktop that can raise windows is this app.
const linuxWindowOnlyApp = {
  name: "Terminal window",
  layer: "cli",
  firstEvent: "SessionStart",
  focus: (session, { ownerLookup, execute }) => raiseSessionWindow(session, ownerLookup, execute),
  open: async () => {
    throw new Error("New Chat needs a terminal the plugin can open tabs in. Start claude in a new tab yourself.");
  },
  describeSelection: (session) => `Raised the terminal window for ${session.owner.tty}.`,
  describePlace: (slot) => `${slot.tty} (window only)`,
};

// Linux: kitty, WezTerm, Konsole and Ghostty select the session's own tab or split through their own
// interfaces, and open New Chat next to it (linux-terminals.mjs).
function linuxTerminalApp(name) {
  return {
    name,
    layer: "cli",
    firstEvent: "SessionStart",
    focus: (session, tools) => focusLinuxTerminal(session, { ...tools, name }),
    open: (session, tools) => openLinuxTerminal(session, { ...tools, name }),
    describeSelection: (session) => `Selected ${session.owner.tty} in ${name}.`,
    describePlace: (slot) => slot.tty,
  };
}

export const APPS = Object.freeze({
  terminal: terminalApp("Terminal"),
  iterm2: terminalApp("iTerm2"),
  ghostty: terminalApp("Ghostty"),
  desktop: desktopApp,
  linuxWindowOnly: linuxWindowOnlyApp,
  kitty: linuxTerminalApp("kitty"),
  wezterm: linuxTerminalApp("WezTerm"),
  konsole: linuxTerminalApp("Konsole"),
  "ghostty-gtk": linuxTerminalApp("Ghostty"),
});

// The app a session runs in, or null for a session that shows lights only. Session data comes from
// hooks and the helper, so only APPS' own keys count: "toString" or "constructor" must not match.
export function appOf(session) {
  const key = session?.app;
  if (typeof key !== "string" || !Object.hasOwn(APPS, key)) return null;
  return APPS[key];
}
