// Prepares a release: bumps the version everywhere it is recorded, adds a CHANGELOG.md section
// from the Conventional Commits since the last tag, runs the checks and commits the result.
//
//   npm run release -- <patch|minor|major|X.Y.Z> [--dry-run]
//
// The tag is not created here. Merge the release commit to main and the release workflow tags
// vX.Y.Z and publishes the GitHub release with this version's changelog section.
import { readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { CHANGELOG_URL, buildSection, git, insertSection, latestTag } from "./changelog.mjs";

const VERSION_FILES = {
  package: new URL("../package.json", import.meta.url),
  lock: new URL("../package-lock.json", import.meta.url),
  plugin: new URL("../.claude-plugin/plugin.json", import.meta.url),
  marketplace: new URL("../.claude-plugin/marketplace.json", import.meta.url),
};

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

function fail(message) {
  console.error(message);
  process.exit(1);
}

function parseVersion(version) {
  const match = SEMVER.exec(version);
  if (!match) fail(`"${version}" is not a version like 1.2.3.`);
  return match.slice(1).map(Number);
}

function isNewer(candidate, current) {
  const a = parseVersion(candidate);
  const b = parseVersion(current);
  for (let index = 0; index < 3; index++) {
    if (a[index] !== b[index]) return a[index] > b[index];
  }
  return false;
}

function nextVersion(current, bump) {
  const [major, minor, patch] = parseVersion(current);
  if (bump === "major") return `${major + 1}.0.0`;
  if (bump === "minor") return `${major}.${minor + 1}.0`;
  if (bump === "patch") return `${major}.${minor}.${patch + 1}`;
  return bump;
}

const readJson = async (url) => JSON.parse(await readFile(url, "utf8"));
const writeJson = (url, value) => writeFile(url, `${JSON.stringify(value, null, 2)}\n`);

async function setVersion(version) {
  const pkg = await readJson(VERSION_FILES.package);
  pkg.version = version;
  await writeJson(VERSION_FILES.package, pkg);

  const lock = await readJson(VERSION_FILES.lock);
  lock.version = version;
  lock.packages[""].version = version;
  await writeJson(VERSION_FILES.lock, lock);

  const plugin = await readJson(VERSION_FILES.plugin);
  plugin.version = version;
  await writeJson(VERSION_FILES.plugin, plugin);

  const marketplace = await readJson(VERSION_FILES.marketplace);
  const entry = marketplace.plugins.find(({ name }) => name === plugin.name);
  entry.version = version;
  await writeJson(VERSION_FILES.marketplace, marketplace);
}

async function readChangelog() {
  try {
    return await readFile(CHANGELOG_URL, "utf8");
  } catch {
    return "";
  }
}

function tagExists(tag) {
  return git("tag", "--list", tag) !== "";
}

function run(command, args) {
  execFileSync(command, args, { stdio: "inherit" });
}

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const bump = args.find((arg) => !arg.startsWith("--"));
if (!bump) fail("Usage: npm run release -- <patch|minor|major|X.Y.Z> [--dry-run]");

const { version: current } = await readJson(VERSION_FILES.package);
const version = nextVersion(current, bump);
const tag = `v${version}`;
if (!isNewer(version, current)) fail(`${version} is not newer than the current version ${current}.`);
if (tagExists(tag)) fail(`Tag ${tag} already exists.`);

const previousTag = latestTag();
const date = new Date().toISOString().slice(0, 10);
const section = buildSection(version, { fromRef: previousTag, date });

if (dryRun) {
  console.log(`Would release ${current} -> ${version} (changes since ${previousTag ?? "the first commit"}):\n`);
  console.log(section);
  process.exit(0);
}

if (git("status", "--porcelain") !== "") fail("Commit or stash your changes before releasing.");

await setVersion(version);
await writeFile(CHANGELOG_URL, insertSection(await readChangelog(), section));
run("npm", ["test"]);
run("npm", ["run", "validate"]);
run("git", ["add", "CHANGELOG.md", ...Object.values(VERSION_FILES).map((url) => url.pathname)]);
run("git", ["commit", "--quiet", "-m", `chore(release): ${tag}`]);

console.log(`
Committed chore(release): ${tag}. Review CHANGELOG.md, then push this branch and merge it to main.
The release workflow tags ${tag} and publishes the GitHub release once it lands on main.`);
