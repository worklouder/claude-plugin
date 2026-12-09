// What the Agent Keys, the joystick and New Chat do: bring a session forward or open a new one,
// in whichever app the session runs (apps.mjs).
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { appOf } from "./apps.mjs";
import { readOwner } from "./identify.mjs";

const run = promisify(execFile);

// ownerLookup and execute are replaced in tests.
export async function focusSession(session, ownerLookup = readOwner, execute = run) {
  const app = appOf(session);
  if (!app) {
    throw new Error("This session is outside Terminal, iTerm2, Ghostty and Claude Desktop, or uses a terminal multiplexer.");
  }
  return app.focus(session, { ownerLookup, execute });
}

export async function newSession(session, ownerLookup = readOwner, execute = run) {
  const app = appOf(session);
  if (!app) {
    throw new Error("Select an active Claude Code session in Terminal, iTerm2, Ghostty or Claude Desktop first.");
  }
  return app.open(session, { ownerLookup, execute });
}
