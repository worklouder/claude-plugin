// Builds CHANGELOG.md sections from Conventional Commits and reads them back as release notes.
//
//   node scripts/changelog.mjs notes 1.3.0   prints the 1.3.0 section, used for the GitHub release
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const CHANGELOG_URL = new URL("../CHANGELOG.md", import.meta.url);
export const CHANGELOG_HEADER = "# Changelog\n\nAll notable changes to this plugin. Versions follow [Semantic Versioning](https://semver.org/).\n";

// Commit types that appear in the changelog, in the order their headings are listed.
// Other types (docs, test, refactor, chore, ci, build, style) are left out.
const SECTIONS = [
  { heading: "Breaking changes", matches: (commit) => commit.breaking },
  { heading: "Features", matches: (commit) => commit.type === "feat" },
  { heading: "Fixes", matches: (commit) => commit.type === "fix" },
  { heading: "Performance", matches: (commit) => commit.type === "perf" },
];

const CONVENTIONAL_SUBJECT = /^(?<type>\w+)(?:\((?<scope>[^)]+)\))?(?<bang>!)?: (?<description>.+)$/;

export function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

// The newest v* tag reachable from HEAD, or null when nothing has been tagged yet.
export function latestTag() {
  try {
    return git("describe", "--tags", "--abbrev=0", "--match", "v*");
  } catch {
    return null;
  }
}

function parseCommit(subject, body) {
  const match = CONVENTIONAL_SUBJECT.exec(subject);
  if (!match) return null;
  const { type, scope, bang, description } = match.groups;
  const breaking = Boolean(bang) || /^BREAKING[ -]CHANGE:/m.test(body);
  return { type, scope, description, breaking };
}

// Conventional commits in fromRef..toRef, oldest first, without merges.
function commitsBetween(fromRef, toRef) {
  const range = fromRef ? `${fromRef}..${toRef}` : toRef;
  const log = git("log", "--reverse", "--no-merges", "--format=%s%x1f%b%x1e", range);
  return log
    .split("\x1e")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [subject, body = ""] = entry.split("\x1f");
      return parseCommit(subject, body);
    })
    .filter(Boolean);
}

// A breaking feat or fix is listed under Breaking changes only, not again under its type.
function belongsUnder(section, commit) {
  if (!section.matches(commit)) return false;
  const isBreakingSection = section.heading === "Breaking changes";
  return isBreakingSection || !commit.breaking;
}

function formatEntry(commit) {
  const scope = commit.scope ? `**${commit.scope}:** ` : "";
  return `- ${scope}${commit.description}`;
}

// A "## [version] - date" section listing the commits in fromRef..toRef.
export function buildSection(version, { fromRef, toRef = "HEAD", date }) {
  const commits = commitsBetween(fromRef, toRef);
  const lines = [`## [${version}] - ${date}`];
  for (const section of SECTIONS) {
    const entries = commits.filter((commit) => belongsUnder(section, commit));
    if (entries.length === 0) continue;
    const { heading } = section;
    lines.push("", `### ${heading}`, "", ...entries.map(formatEntry));
  }
  if (lines.length === 1) lines.push("", "Maintenance only; no user-facing changes.");
  return `${lines.join("\n")}\n`;
}

// Adds a section above the newest one, creating CHANGELOG.md content when there is none.
export function insertSection(changelog, section) {
  const existing = changelog || CHANGELOG_HEADER;
  const firstSection = existing.indexOf("\n## ");
  if (firstSection === -1) return `${existing.trimEnd()}\n\n${section}`;
  return `${existing.slice(0, firstSection + 1)}${section}\n${existing.slice(firstSection + 1)}`;
}

// The body of one version's section, without its heading.
export function sectionBody(changelog, version) {
  const heading = `## [${version}]`;
  const start = changelog.indexOf(heading);
  if (start === -1) return null;
  const bodyStart = changelog.indexOf("\n", start) + 1;
  const next = changelog.indexOf("\n## ", bodyStart);
  const end = next === -1 ? changelog.length : next;
  return changelog.slice(bodyStart, end).trim();
}

async function printNotes(version) {
  const changelog = await readFile(CHANGELOG_URL, "utf8");
  const body = sectionBody(changelog, version);
  if (body === null) {
    console.error(`CHANGELOG.md has no section for ${version}.`);
    process.exit(1);
  }
  console.log(body);
}

// True when this file was started with `node scripts/changelog.mjs`, not imported. Both paths
// are resolved so spaces, percent-encoding and symlinks (macOS /tmp) don't hide a direct run.
function isRunDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

const [command, version] = process.argv.slice(2);
if (isRunDirectly()) {
  if (command === "notes" && version) {
    await printNotes(version);
  } else {
    console.error("Usage: node scripts/changelog.mjs notes <version>");
    process.exit(1);
  }
}
