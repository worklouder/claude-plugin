import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { isOlderVersion, readPluginVersion } from "../src/shared/plugin-version.mjs";

test("the plugin version comes from plugin.json", async () => {
  const plugin = JSON.parse(await readFile(new URL("../.claude-plugin/plugin.json", import.meta.url), "utf8"));
  assert.equal(await readPluginVersion(), plugin.version);
});

test("only a helper older than this code counts as older", () => {
  assert.equal(isOlderVersion("1.4.0", "1.5.0"), true);
  assert.equal(isOlderVersion("1.4.9", "1.10.0"), true);
  assert.equal(isOlderVersion("0.9.9", "1.0.0"), true);
  assert.equal(isOlderVersion("1.5.0", "1.5.0"), false);
  assert.equal(isOlderVersion("1.6.0", "1.5.0"), false);
  assert.equal(isOlderVersion("2.0.0", "1.9.9"), false);
  // A helper from before versions were reported sends no version field.
  assert.equal(isOlderVersion(undefined, "1.5.0"), true);
  // A helper that couldn't read its version, or reports one that doesn't parse, is kept.
  assert.equal(isOlderVersion(null, "1.5.0"), false);
  assert.equal(isOlderVersion("garbage", "1.5.0"), false);
  assert.equal(isOlderVersion("1.4.0-beta.1", "1.5.0"), false);
  // With its own version unknown, the hook keeps whatever helper runs.
  assert.equal(isOlderVersion(undefined, null), false);
  assert.equal(isOlderVersion("1.0.0", "garbage"), false);
});
