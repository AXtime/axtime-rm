// SPDX-License-Identifier: AGPL-3.0-only

// Changelog entries as one file per change, so pull requests never edit CHANGELOG.md at the same
// place and never conflict there. Each PR adds `changelog.d/<name>.<type>.md`; the release PR
// gathers every file under the new version's heading and deletes them (changelog.d/README.md).
//
//   node scripts/changelog.js                     what the next release's notes will say
//   node scripts/changelog.js check               fail on a badly named or empty file
//   node scripts/changelog.js release 3.0.0 [--date 2027-01-10]
//                                                 move the files into CHANGELOG.md, delete them

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** Keep a Changelog sections, in the order they appear under a version. */
export const TYPES = ['added', 'changed', 'deprecated', 'removed', 'fixed', 'security'];

const HEADINGS = Object.fromEntries(TYPES.map((t) => [t, t[0].toUpperCase() + t.slice(1)]));

/**
 * Files in changelog.d that aren't entries: the README, and anything an OS or editor leaves
 * there (`.DS_Store`, `Thumbs.db`, `entry.added.md~`, swap files).
 * @param {string} name
 */
const ignored = (name) => name === 'README.md' || name.startsWith('.') || !name.endsWith('.md');

/**
 * @typedef {{ file: string, type: string, text: string, time: number }} Entry
 *   `text` is one or more Markdown list items; `time` orders entries (newest first).
 */

/**
 * The section type of an entry file name (`216-run-group.fixed.md` → `fixed`), or null when the
 * name doesn't follow the pattern.
 * @param {string} name
 * @returns {string | null}
 */
export function entryType(name) {
  const match = /^[a-z0-9][a-z0-9._-]*\.([a-z]+)\.md$/.exec(name);
  return match && TYPES.includes(match[1]) ? match[1] : null;
}

/**
 * An entry file's text as list items: a file written as a plain paragraph becomes one item.
 * @param {string} raw
 * @returns {string}
 */
export function entryText(raw) {
  const text = raw.replace(/\r\n/g, '\n').trim();
  return /^[-*] /.test(text) ? text : `- ${text}`;
}

/**
 * Problems with the files in changelog.d, one line each.
 * @param {{ name: string, raw: string }[]} files
 * @returns {string[]}
 */
export function problems(files) {
  const out = [];
  for (const { name, raw } of files) {
    if (ignored(name)) continue;
    if (!entryType(name)) {
      out.push(
        `changelog.d/${name}: name it <short-name>.<type>.md, with <type> one of ${TYPES.join(', ')}.`,
      );
    } else if (!raw.trim()) {
      out.push(`changelog.d/${name}: the file is empty.`);
    }
  }
  return out;
}

/**
 * Sections for a version's notes, `### Added` and so on, newest entry first in each.
 * @param {Entry[]} entries
 * @returns {Map<string, string[]>} heading → list items, in TYPES order, empty ones left out
 */
function groupEntries(entries) {
  const sorted = [...entries].sort((a, b) => b.time - a.time || a.file.localeCompare(b.file));
  /** @type {Map<string, string[]>} */
  const groups = new Map();
  for (const type of TYPES) {
    const items = sorted.filter((e) => e.type === type).map((e) => e.text);
    if (items.length) groups.set(HEADINGS[type], items);
  }
  return groups;
}

/**
 * The entries as Markdown, the way they'd read under a version heading.
 * @param {Entry[]} entries
 * @returns {string}
 */
export function renderEntries(entries) {
  return [...groupEntries(entries)]
    .map(([heading, items]) => `### ${heading}\n${items.join('\n')}`)
    .join('\n\n');
}

/**
 * CHANGELOG.md with the entries under `## [version] - date`. The section goes right after
 * Unreleased; when it's already there as the newest version (the script ran before more PRs
 * merged), the new entries join its sections at the top and its intro and older entries stay as
 * they are. An older version is refused, so a mistyped version can't rewrite shipped notes.
 * @param {string} changelog
 * @param {string} version
 * @param {string} date YYYY-MM-DD
 * @param {Entry[]} entries
 * @returns {string}
 */
export function addRelease(changelog, version, date, entries) {
  const lines = changelog.replace(/\r\n/g, '\n').split('\n');
  const isVersion = (/** @type {string} */ l) => /^## \[/.test(l);
  const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
  const groups = groupEntries(entries);

  if (start === -1) {
    const unreleased = lines.findIndex((l) => l.startsWith('## [Unreleased]'));
    if (unreleased === -1) throw new Error('CHANGELOG.md has no "## [Unreleased]" heading.');
    let at = lines.findIndex((l, i) => i > unreleased && isVersion(l));
    if (at === -1) at = lines.length;
    const section = [`## [${version}] - ${date}`, renderEntries(entries), ''];
    // Keep one blank line between Unreleased's text and the new heading.
    while (at > unreleased + 1 && lines[at - 1] === '') at--;
    lines.splice(at, 0, '', ...section);
    return `${lines
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trimEnd()}\n`;
  }

  const newest = lines.findIndex((l) => isVersion(l) && !l.startsWith('## [Unreleased]'));
  if (start !== newest) {
    throw new Error(`${version} is not the newest version in CHANGELOG.md; it's already out.`);
  }
  let end = lines.findIndex((l, i) => i > start && isVersion(l));
  if (end === -1) end = lines.length;
  const body = lines.slice(start + 1, end);
  for (const [heading, items] of groups) {
    const at = body.indexOf(`### ${heading}`);
    if (at !== -1) {
      body.splice(at + 1, 0, ...items);
      continue;
    }
    // A section the version doesn't have yet goes before the first later one in TYPES order.
    const later = TYPES.slice(TYPES.indexOf(heading.toLowerCase()) + 1).map((t) => HEADINGS[t]);
    let before = body.findIndex((l) => later.some((h) => l === `### ${h}`));
    if (before === -1) {
      before = body.length;
      while (before > 0 && body[before - 1] === '') before--;
    }
    body.splice(
      before,
      0,
      ...(before > 0 && body[before - 1] !== '' ? [''] : []),
      `### ${heading}`,
      ...items,
      '',
    );
  }
  lines.splice(start + 1, end - start - 1, ...body);
  return `${lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()}\n`;
}

/**
 * When each file was first committed (seconds), so entries read newest first; files not
 * committed yet count as now.
 * @param {string} root
 * @param {string} file path relative to root
 * @returns {number}
 */
function addedTime(root, file) {
  try {
    const out = execFileSync('git', ['log', '--diff-filter=A', '--format=%ct', '--', file], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    // git log lists newest first; the file's first add is the last line.
    const first = out.split('\n').at(-1);
    if (first) return Number(first);
  } catch {
    // Not a git checkout: fall back to the file's own time.
  }
  return Math.floor(statSync(path.join(root, file)).mtimeMs / 1000);
}

/**
 * Whether the version has a release tag in this checkout (a clone without tags says no).
 * @param {string} root
 * @param {string} version
 * @returns {boolean}
 */
function isTagged(root, version) {
  try {
    return (
      execFileSync('git', ['tag', '--list', `v${version}`], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim() !== ''
    );
  } catch {
    return false;
  }
}

/**
 * The files in a changelog.d folder.
 * @param {string} dir
 * @returns {{ name: string, raw: string }[]}
 */
function readFolder(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => ({ name: d.name, raw: readFileSync(path.join(dir, d.name), 'utf8') }));
}

/**
 * The entries in changelog.d, or the problems that stop reading them.
 * @param {string} root
 * @returns {{ entries: Entry[], problems: string[] }}
 */
export function readEntries(root) {
  const files = readFolder(path.join(root, 'changelog.d'));
  const found = problems(files);
  const entries = files
    .filter((f) => !ignored(f.name) && entryType(f.name) && f.raw.trim())
    .map((f) => ({
      file: f.name,
      type: /** @type {string} */ (entryType(f.name)),
      text: entryText(f.raw),
      time: addedTime(root, path.join('changelog.d', f.name)),
    }));
  return { entries, problems: found };
}

if (import.meta.main) {
  const root = path.resolve(import.meta.dirname, '..');
  const [command = 'show', version] = process.argv.slice(2);
  const { entries, problems: found } = readEntries(root);
  if (found.length) {
    for (const p of found) console.error(p);
    process.exit(1);
  }

  if (command === 'check') {
    console.log(`changelog.d: ${entries.length} entries waiting for the next release.`);
  } else if (command === 'show') {
    console.log(entries.length ? renderEntries(entries) : 'No entries in changelog.d.');
  } else if (command === 'release') {
    if (!version || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(version)) {
      console.error('Usage: node scripts/changelog.js release <version> [--date YYYY-MM-DD]');
      process.exit(1);
    }
    const dateAt = process.argv.indexOf('--date');
    const date = dateAt === -1 ? new Date().toISOString().slice(0, 10) : process.argv[dateAt + 1];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) {
      console.error('--date needs YYYY-MM-DD.');
      process.exit(1);
    }
    if (!entries.length) {
      console.error('No entries in changelog.d: nothing to release.');
      process.exit(1);
    }
    if (isTagged(root, version)) {
      console.error(`v${version} is already tagged: pick the next version.`);
      process.exit(1);
    }
    const file = path.join(root, 'CHANGELOG.md');
    let updated;
    try {
      updated = addRelease(readFileSync(file, 'utf8'), version, date, entries);
    } catch (err) {
      console.error(/** @type {Error} */ (err).message);
      process.exit(1);
    }
    writeFileSync(file, updated);
    for (const e of entries) rmSync(path.join(root, 'changelog.d', e.file));
    console.log(
      `Moved ${entries.length} entries under ${version} in CHANGELOG.md and deleted them from changelog.d.`,
    );
  } else {
    console.error(`Unknown command "${command}". Use show, check or release.`);
    process.exit(1);
  }
}
