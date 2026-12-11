// What the Agent Keys, the joystick and New Chat do: bring a session forward or open a new one,
// in whichever app the session runs (apps.mjs).
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { findSessionActions } from "./apps.mjs";
import { readOwner } from "./identify.mjs";

const run = promisify(execFile);

// Why a key can't use a session that shows lights only. The reasons differ by platform: macOS
// supports five terminal apps; Linux selects tabs in four and raises any other terminal's window
// where the desktop allows it.
const LIGHTS_ONLY = {
  darwin: {
    focus: "This session is outside Terminal, iTerm2, Ghostty, kitty, WezTerm, tmux and Claude Desktop, or runs in GNU screen.",
    open: "Select an active Claude Code session in Terminal, iTerm2, Ghostty, kitty, WezTerm, tmux or Claude Desktop first.",
  },
  linux: {
    focus: "This session shows lights only: it runs in screen, or in a terminal other than kitty, WezTerm, Konsole and Ghostty on a desktop that can't raise windows.",
    open: "New Chat needs kitty, WezTerm, Konsole or Ghostty, or tmux. Start claude in a new tab yourself.",
  },
};

export function lightsOnlyMessage(action, platform = process.platform) {
  const messages = LIGHTS_ONLY[platform] ?? LIGHTS_ONLY.darwin;
  return messages[action];
}

// ownerLookup, execute and platform are replaced in tests.
export async function focusSession(session, ownerLookup = readOwner, execute = run, platform = process.platform) {
  const actions = findSessionActions(session, platform);
  if (!actions) throw new Error(lightsOnlyMessage("focus", platform));
  return actions.focus(session, { name: actions.name, ownerLookup, execute });
}

export async function newSession(session, ownerLookup = readOwner, execute = run, platform = process.platform) {
  const actions = findSessionActions(session, platform);
  if (!actions) throw new Error(lightsOnlyMessage("open", platform));
  return actions.open(session, { name: actions.name, ownerLookup, execute });
}
