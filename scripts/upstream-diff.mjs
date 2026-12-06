#!/usr/bin/env node
/**
 * Report upstream pstack files that changed since the pinned commit, mapped to local paths.
 *
 * Read-only, except for `--map`. Clones `cursor/plugins` into .cache/ if needed, fetches the
 * default branch, and prints one line per changed upstream path with its local counterpart.
 *
 * Usage: node scripts/upstream-diff.mjs [--json]
 *        node scripts/upstream-diff.mjs --map   # regenerate docs/planning/upstream-map.json
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CACHE = path.join(ROOT, ".cache", "upstream-plugins");
const UPSTREAM = "https://github.com/cursor/plugins.git";
const PIN = "ab87fbc2134ca71833bfb23e44ac4cb398960053";
const SCOPE = "pstack/";

function git(args, options = {}) {
  const result = spawnSync("git", args, { encoding: "utf8", ...options });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

function ensureClone() {
  if (!existsSync(CACHE)) {
    mkdirSync(path.dirname(CACHE), { recursive: true });
    git(["clone", "--filter=blob:none", "--sparse", UPSTREAM, CACHE]);
    git(["sparse-checkout", "set", "pstack"], { cwd: CACHE });
  }
  git(["fetch", "--quiet", "origin"], { cwd: CACHE });
  try {
    git(["cat-file", "-e", `${PIN}^{commit}`], { cwd: CACHE });
  } catch {
    git(["fetch", "--quiet", "origin", PIN], { cwd: CACHE });
  }
}

function defaultBranch() {
  const ref = git(
    ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"],
    { cwd: CACHE },
  ).trim();
  return ref.replace(/^origin\//, "");
}

const RENAMES = { "poteto-help": "pstack-help" };
const AGENTS = {
  "poteto-agent.md": "pstack-poteto-mode",
  "comment-sicko.md": "pstack-no-comments",
};
const REMOVED = [
  "pstack/skills/make-bot-ui/",
  "pstack/skills/ketchup-video/",
  "pstack/automations/",
  "pstack/skills/poteto-mode/references/bugbot-triage.md",
  "pstack/skills/poteto-mode/scripts/watch-pr/",
];

export function localPath(upstreamPath) {
  if (REMOVED.some((prefix) => upstreamPath.startsWith(prefix))) {
    return "(removed)";
  }
  const relative = upstreamPath.slice(SCOPE.length);
  const skills = relative.match(/^skills\/([a-z0-9-]+)\/(.*)$/);
  if (skills) {
    const [, name, rest] = skills;
    const local = RENAMES[name] ?? (name === "setup-pstack" ? name : `pstack-${name}`);
    return path.join("skills", "pstack-pi", local, rest);
  }
  const agents = relative.match(/^agents\/(.+)$/);
  if (agents) {
    const skill = AGENTS[agents[1]];
    if (!skill) return `(unmapped) ${relative}`;
    return path.join("skills", "pstack-pi", skill, "references", agents[1]);
  }
  if (relative.startsWith("docs/guide/")) {
    return path.join("docs", relative.slice("docs/".length));
  }
  return `(unmapped) ${relative}`;
}

function mapEntry(upstreamPath) {
  const local = localPath(upstreamPath);
  if (local === "(removed)") return { upstream: upstreamPath, local: null, status: "removed" };
  if (local.startsWith("(unmapped)")) {
    return { upstream: upstreamPath, local: null, status: "unmapped" };
  }
  if (!existsSync(path.join(ROOT, local))) {
    return { upstream: upstreamPath, local, status: "missing" };
  }
  return { upstream: upstreamPath, local, status: "local" };
}

function main() {
  ensureClone();
  const branch = defaultBranch();

  if (process.argv.includes("--map")) {
    const tree = git(["ls-tree", "-r", "--name-only", PIN, "--", SCOPE], { cwd: CACHE });
    const entries = [
      ...new Set(
        tree
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean),
      ),
    ]
      .sort()
      .map(mapEntry);
    const target = path.join(ROOT, "docs", "planning", "upstream-map.json");
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, `${JSON.stringify({ pin: PIN, branch, scope: SCOPE, entries }, null, 2)}\n`);
    const counts = entries.reduce((out, entry) => {
      out[entry.status] = (out[entry.status] ?? 0) + 1;
      return out;
    }, {});
    process.stdout.write(
      `wrote ${entries.length} mapping(s) to ${path.relative(ROOT, target)} ${JSON.stringify(counts)}\n`,
    );
    return;
  }

  const output = git(
    ["log", "--name-only", "--pretty=format:", `${PIN}..origin/${branch}`, "--", SCOPE],
    { cwd: CACHE },
  );
  const changed = [...new Set(output.split("\n").map((line) => line.trim()).filter(Boolean))].sort();

  const rows = changed.map((file) => ({ upstream: file, local: localPath(file) }));

  if (process.argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify({ pin: PIN, branch, files: rows }, null, 2)}\n`);
    return;
  }

  if (rows.length === 0) {
    process.stdout.write(`no upstream changes since ${PIN.slice(0, 7)} on ${branch}\n`);
    return;
  }

  process.stdout.write(`${rows.length} file(s) changed upstream since ${PIN.slice(0, 7)} on ${branch}:\n`);
  for (const row of rows) {
    process.stdout.write(`  ${row.upstream}\n    -> ${row.local}\n`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`upstream-diff: ${error.message}\n`);
    process.exitCode = 1;
  }
}
