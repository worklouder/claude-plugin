// Claude Desktop on macOS: claude:// links bring a Code session forward and open New Chat.
import { isDesktopId } from "../identify.mjs";

const DESKTOP_BUNDLE = "com.anthropic.claudefordesktop";
const SCRATCH = /\/Library\/Application Support\/Claude\/scratch-workspaces\//;

// Claude Desktop opens claude://code/ links, but macOS can leave another app in front when the link
// comes from a background process, so the app is activated by bundle ID afterwards.
async function openDesktop(url, action, execute) {
  try {
    await execute("/usr/bin/open", [url], { timeout: 5000 });
    await execute("/usr/bin/open", ["-b", DESKTOP_BUNDLE], { timeout: 5000 });
  } catch (error) {
    throw new Error(`Could not ${action} in Claude Desktop.`, { cause: error });
  }
}

// claude://code/continue isn't in Claude Desktop's published link list; it backs the app's own
// "Continue Last Claude Code Session" menu item. It also resumes a session whose process has stopped,
// so the session's process isn't checked first.
async function focusDesktopSession(session, { execute }) {
  if (!isDesktopId(session.desktopId)) throw new Error("That Claude Desktop session has no session ID.");
  const url = `claude://code/continue?session=${encodeURIComponent(session.desktopId)}`;
  await openDesktop(url, "open the Claude Code session", execute);
}

// Sessions started without a project folder run in Claude Desktop's own scratch folder, which a new
// session shouldn't reuse, so New Chat opens the app's new-session page without a folder then.
function newDesktopSessionUrl(cwd) {
  if (!cwd || SCRATCH.test(cwd)) return "claude://code/new";
  return `claude://code/new?folder=${encodeURIComponent(cwd)}`;
}

async function newDesktopSession(session, { execute }) {
  await openDesktop(newDesktopSessionUrl(session.cwd), "open a new Claude Code session", execute);
}

export const CLAUDE_DESKTOP = Object.freeze({ focus: focusDesktopSession, open: newDesktopSession });
