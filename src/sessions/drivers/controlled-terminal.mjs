// Terminals the plugin controls through their own interface (kitty's remote control, wezterm cli,
// Konsole's D-Bus API, Ghostty's GTK actions): an Agent Key selects the session's exact tab or split,
// and New Chat opens a tab next to it. Each terminal has a driver:
//   focus(target, execute)        selects the tab or split stored in the session's target
//   open(target, cwd, execute)    opens a tab in cwd and starts claude in it
// and each platform has its own way to bring the terminal's window to the front afterwards.
import { sameOwner } from "../identify.mjs";

// What every driver runs its terminal's commands with, and the command New Chat starts.
export const COMMAND_OPTIONS = { timeout: 3000 };
export const START_COMMAND = "claude";

function commandFailure(error, name) {
  if (error.code === "ENOENT") return new Error(`The ${name} command was not found.`);
  return error;
}

async function isStillRunning(session, ownerLookup) {
  return sameOwner(await ownerLookup(session.owner.pid), session.owner);
}

// Where the session is in the terminal, recorded by the hook. Without it, no tab can be selected.
function hasTarget(session) {
  return typeof session.target === "object" && session.target !== null;
}

function selectTab(driver, session, execute) {
  if (!hasTarget(session)) throw new Error("The plugin didn't record where this session is in the terminal. Send a prompt in it, then try again.");
  return driver.focus(session.target, execute);
}

// The tab couldn't be selected, for example because kitty isn't set up for remote control: the window
// still comes forward, as it does for any other terminal, and the error says why the tab wasn't selected.
async function raiseWithoutTab(failure, raiseWindow, session, { name, ownerLookup, execute }) {
  try {
    await raiseWindow(session, ownerLookup, execute);
  } catch {
    return failure;
  }
  return new Error(`Brought ${name} forward without selecting the session's tab. ${failure.message}`, { cause: failure });
}

// Selects the session's tab, then raises the terminal's window, which selecting a tab doesn't always
// do. Raising is best effort once the tab is selected.
async function focusControlledTerminal(driver, raiseWindow, session, tools) {
  const { name, ownerLookup, execute } = tools;
  if (!await isStillRunning(session, ownerLookup)) throw new Error("That Claude Code session has closed.");
  try {
    await selectTab(driver, session, execute);
  } catch (error) {
    throw await raiseWithoutTab(commandFailure(error, name), raiseWindow, session, tools);
  }
  await raiseWindow(session, ownerLookup, execute).catch(() => {});
}

// New Chat opens a tab next to the session, in its project folder, and starts claude there.
async function openControlledTerminal(driver, session, { name, ownerLookup, execute }) {
  if (!session.cwd || !await isStillRunning(session, ownerLookup)) {
    throw new Error("Select an active Claude Code session first.");
  }
  if (!hasTarget(session)) {
    throw new Error("The plugin didn't record where this session is in the terminal. Send a prompt in it, then try again.");
  }
  try {
    await driver.open(session.target, session.cwd, execute);
  } catch (error) {
    throw commandFailure(error, name);
  }
}

// A terminal's focus and open, for its entry in apps.mjs. raiseWindow(session, ownerLookup, execute)
// brings the terminal's window to the front on this platform. selectTab(target, execute) selects a
// tab without a session around it: tmux uses it for the terminal its client runs in (drivers/tmux.mjs).
export function createControlledTerminal(driver, raiseWindow) {
  return {
    focus: (session, tools) => focusControlledTerminal(driver, raiseWindow, session, tools),
    open: (session, tools) => openControlledTerminal(driver, session, tools),
    selectTab: (target, execute) => driver.focus(target, execute),
  };
}

// macOS: after the terminal selects the tab, activating the app by its bundle ID brings that tab's window
// forward. Used as createControlledTerminal's raiseWindow.
export function createMacAppActivation(bundle) {
  return (session, ownerLookup, execute) => execute("/usr/bin/open", ["-b", bundle], { timeout: 5000 });
}
