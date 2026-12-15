// The version of the plugin this code belongs to, from .claude-plugin/plugin.json. Hooks compare it with
// the running helper's to replace a helper left running from an older version (helper-connection.mjs).
import { readFile } from "node:fs/promises";

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/;

let ownVersion = null;

// Read once per process. Resolves to null when the file can't be read.
export function readPluginVersion() {
  ownVersion ??= readFile(new URL("../../.claude-plugin/plugin.json", import.meta.url), "utf8")
    .then((text) => JSON.parse(text).version)
    .catch(() => null);
  return ownVersion;
}

function parseVersion(version) {
  const match = typeof version === "string" ? VERSION.exec(version) : null;
  if (!match) return null;
  return match.slice(1).map(Number);
}

// True when `other` is older than `own`. A helper from before versions were reported sends no version
// field (undefined), which counts as older. A helper that couldn't read its own version sends null, and
// that counts as not older, like any version that doesn't parse: replacing it would start another helper
// that may fail the same way, and each replacement forgets every session. Nothing counts as older when
// `own` itself is unknown.
export function isOlderVersion(other, own) {
  const ownParts = parseVersion(own);
  if (!ownParts) return false;
  if (other === undefined) return true;
  const otherParts = parseVersion(other);
  if (!otherParts) return false;
  for (let index = 0; index < ownParts.length; index += 1) {
    if (otherParts[index] !== ownParts[index]) return otherParts[index] < ownParts[index];
  }
  return false;
}
