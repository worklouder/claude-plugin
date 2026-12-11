// Claude Desktop's own records of its Code sessions, read to learn when a session was archived or
// deleted: a desktop session outlives its process, so no hook event says it ended. Bringing a session
// forward is drivers/claude-desktop.mjs.
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { isDesktopId } from "./identify.mjs";

const DESKTOP_SESSIONS = join(homedir(), "Library", "Application Support", "Claude", "claude-code-sessions");

async function listFolders(path) {
  try {
    const entries = await readdir(path, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

// Claude Desktop keeps each Code session in <account>/<organization>/<desktopId>.json.
async function listOrganizationFolders(base) {
  const folders = [];
  for (const account of await listFolders(base)) {
    for (const organization of await listFolders(join(base, account))) {
      folders.push(join(base, account, organization));
    }
  }
  return folders;
}

// Returns the session file's text, or null when no organization folder has it.
async function readDesktopSessionFile(folders, desktopId) {
  for (const folder of folders) {
    try {
      return await readFile(join(folder, `${desktopId}.json`), "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return null;
}

// Reads Claude Desktop's own record of a session. Returns "active", "archived", "missing", or
// "unknown" when the record can't be read right now, for example while the app rewrites it.
// Only "archived" and "missing" free a key, so anything uncertain must be "unknown".
export async function desktopSessionState(desktopId, base = DESKTOP_SESSIONS) {
  if (!isDesktopId(desktopId)) return "unknown";
  let text;
  try {
    const folders = await listOrganizationFolders(base);
    // No session folders at all means the app keeps its records elsewhere now, for example after
    // an update, not that every session was deleted.
    if (!folders.length) return "unknown";
    text = await readDesktopSessionFile(folders, desktopId);
  } catch {
    return "unknown";
  }
  if (text === null) return "missing";
  let record;
  try {
    record = JSON.parse(text);
  } catch {
    return "unknown";
  }
  if (record.isArchived === true) return "archived";
  return "active";
}
