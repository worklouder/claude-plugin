import assert from "node:assert/strict";
import { test } from "node:test";
import { CHANGELOG_HEADER, insertSection, sectionBody } from "../scripts/changelog.mjs";

const older = "## [1.0.0] - 2026-01-01\n\n### Fixes\n\n- first fix\n";
const newer = "## [1.1.0] - 2026-02-01\n\n### Features\n\n- new thing\n";

test("insertSection starts a changelog with the header", () => {
  assert.equal(insertSection("", older), `${CHANGELOG_HEADER}\n${older}`);
});

test("insertSection puts the new section above the newest one", () => {
  const changelog = insertSection(insertSection("", older), newer);
  assert.ok(changelog.indexOf("[1.1.0]") < changelog.indexOf("[1.0.0]"));
  assert.ok(changelog.startsWith(CHANGELOG_HEADER));
});

test("sectionBody returns one version's notes without its heading", () => {
  const changelog = insertSection(insertSection("", older), newer);
  assert.equal(sectionBody(changelog, "1.1.0"), "### Features\n\n- new thing");
  assert.equal(sectionBody(changelog, "1.0.0"), "### Fixes\n\n- first fix");
  assert.equal(sectionBody(changelog, "9.9.9"), null);
});
