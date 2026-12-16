// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  addRelease,
  entryText,
  entryType,
  problems,
  readEntries,
  renderEntries,
} from '../../../scripts/changelog.js';
import { notesFor } from '../../../scripts/release-notes.js';

const ROOT = path.resolve(import.meta.dirname, '../../..');

/** @param {string} file @param {string} type @param {string} text @param {number} time */
const entry = (file, type, text, time) => ({ file, type, text, time });

const CHANGELOG = `# Changelog

Intro.

## [Unreleased]
Entries are in changelog.d.

## [3.0.0-alpha.5] - 2026-12-16
Fifth alpha.

### Added
- Old thing.
`;

test('entry file names carry a Keep a Changelog type', () => {
  assert.equal(entryType('216-run-group.fixed.md'), 'fixed');
  assert.equal(entryType('usb_drive.sizes.added.md'), 'added');
  assert.equal(entryType('note.security.md'), 'security');
  assert.equal(entryType('216-run-group.md'), null);
  assert.equal(entryType('216.fix.md'), null);
  assert.equal(entryType('Big.added.md'), null);
  assert.equal(entryType('.added.md'), null);
  assert.equal(entryType('x.added.txt'), null);
});

test('an entry written as a paragraph becomes one list item', () => {
  assert.equal(entryText('Fixed the thing.\n'), '- Fixed the thing.');
  assert.equal(entryText('- One.\r\n- Two.\r\n'), '- One.\n- Two.');
  assert.equal(entryText('* Star.'), '* Star.');
});

test('problems: bad names and empty files, but the README is fine', () => {
  assert.deepEqual(
    problems([
      { name: 'README.md', raw: '# Changelog entries' },
      { name: '.DS_Store', raw: 'x' },
      { name: 'Thumbs.db', raw: 'x' },
      { name: 'ok.added.md~', raw: 'x' },
      { name: '.ok.added.md.swp', raw: 'x' },
      { name: 'ok.added.md', raw: '- Fine.' },
      { name: 'oops.md', raw: '- No type.' },
      { name: 'blank.fixed.md', raw: '  \n' },
    ]),
    [
      'changelog.d/oops.md: name it <short-name>.<type>.md, with <type> one of added, changed, deprecated, removed, fixed, security.',
      'changelog.d/blank.fixed.md: the file is empty.',
    ],
  );
});

test('entries render by type in Keep a Changelog order, newest first in each', () => {
  const md = renderEntries([
    entry('a.fixed.md', 'fixed', '- Fix A.', 1),
    entry('b.added.md', 'added', '- Add B.', 1),
    entry('c.added.md', 'added', '- Add C.', 2),
    entry('d.added.md', 'added', '- Add D.', 2),
  ]);
  assert.equal(md, '### Added\n- Add C.\n- Add D.\n- Add B.\n\n### Fixed\n- Fix A.');
});

test('a release goes between Unreleased and the last version, and its notes read back', () => {
  const out = addRelease(CHANGELOG, '3.0.0-alpha.6', '2026-12-20', [
    entry('a.fixed.md', 'fixed', '- Fix A.', 1),
    entry('b.added.md', 'added', '- Add B.', 1),
  ]);
  assert.equal(
    out,
    `# Changelog

Intro.

## [Unreleased]
Entries are in changelog.d.

## [3.0.0-alpha.6] - 2026-12-20
### Added
- Add B.

### Fixed
- Fix A.

## [3.0.0-alpha.5] - 2026-12-16
Fifth alpha.

### Added
- Old thing.
`,
  );
  assert.equal(notesFor(out, '3.0.0-alpha.6'), '### Added\n- Add B.\n\n### Fixed\n- Fix A.');
  assert.equal(notesFor(out, '3.0.0-alpha.5'), 'Fifth alpha.\n\n### Added\n- Old thing.');
});

test('the first release goes at the end when no version is there yet', () => {
  const out = addRelease('# Changelog\n\n## [Unreleased]\n', '1.0.0', '2027-01-01', [
    entry('a.added.md', 'added', '- First.', 1),
  ]);
  assert.equal(
    out,
    '# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2027-01-01\n### Added\n- First.\n',
  );
});

test('running release again adds new entries to the version and keeps what is there', () => {
  const first = addRelease(CHANGELOG, '3.0.0-alpha.6', '2026-12-20', [
    entry('b.added.md', 'added', '- Add B.', 1),
    entry('z.security.md', 'security', '- Secure Z.', 1),
  ]);
  // The release PR writes its intro by hand between runs.
  const withIntro = first.replace(
    '## [3.0.0-alpha.6] - 2026-12-20\n',
    '## [3.0.0-alpha.6] - 2026-12-20\nSixth alpha.\n\n',
  );
  const again = addRelease(withIntro, '3.0.0-alpha.6', '2026-12-21', [
    entry('c.added.md', 'added', '- Add C.', 2),
    entry('d.fixed.md', 'fixed', '- Fix D.', 2),
    entry('e.changed.md', 'changed', '- Change E.', 2),
  ]);
  assert.equal(
    notesFor(again, '3.0.0-alpha.6'),
    'Sixth alpha.\n\n### Added\n- Add C.\n- Add B.\n\n### Changed\n- Change E.\n\n### Fixed\n- Fix D.\n\n### Security\n- Secure Z.',
  );
  assert.match(again, /## \[3\.0\.0-alpha\.6\] - 2026-12-20\n/, 'keeps the first date');
  assert.equal(notesFor(again, '3.0.0-alpha.5'), 'Fifth alpha.\n\n### Added\n- Old thing.');
});

test('an older version is refused, so shipped notes stay as they are', () => {
  const out = addRelease(CHANGELOG, '3.0.0-alpha.6', '2026-12-20', [
    entry('a.added.md', 'added', '- A.', 1),
  ]);
  assert.throws(
    () => addRelease(out, '3.0.0-alpha.5', '2026-12-21', [entry('b.added.md', 'added', '- B.', 2)]),
    /not the newest version/,
  );
});

test('a changelog without Unreleased is refused', () => {
  assert.throws(
    () =>
      addRelease('# Changelog\n', '1.0.0', '2027-01-01', [entry('a.added.md', 'added', '- A.', 1)]),
    /Unreleased/,
  );
});

test('the repository’s own changelog.d entries are all well named', () => {
  const { problems: found } = readEntries(ROOT);
  assert.deepEqual(found, []);
});

test('release command moves the files into CHANGELOG.md and deletes them', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'axtime-changelog-'));
  try {
    mkdirSync(path.join(dir, 'scripts'));
    mkdirSync(path.join(dir, 'changelog.d'));
    cpSync(path.join(ROOT, 'scripts/changelog.js'), path.join(dir, 'scripts/changelog.js'));
    writeFileSync(path.join(dir, 'CHANGELOG.md'), CHANGELOG);
    writeFileSync(path.join(dir, 'changelog.d/README.md'), '# Entries\n');
    writeFileSync(path.join(dir, 'changelog.d/1-thing.added.md'), 'Add a thing.\n');
    const script = path.join(dir, 'scripts/changelog.js');
    const run = (/** @type {string[]} */ ...args) =>
      execFileSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8' });

    assert.match(run(), /### Added\n- Add a thing\./);
    run('release', '3.0.0-alpha.6', '--date', '2026-12-20');
    assert.equal(
      notesFor(readFileSync(path.join(dir, 'CHANGELOG.md'), 'utf8'), '3.0.0-alpha.6'),
      '### Added\n- Add a thing.',
    );
    assert.equal(existsSync(path.join(dir, 'changelog.d/1-thing.added.md')), false);
    assert.equal(existsSync(path.join(dir, 'changelog.d/README.md')), true);

    // Nothing left to release, a bad version and a bad file name are all refused.
    assert.throws(() => run('release', '3.0.0-alpha.7'), /nothing to release/);
    writeFileSync(path.join(dir, 'changelog.d/2.added.md'), '- Two.');
    assert.throws(() => run('release', 'next'), /Usage/);
    writeFileSync(path.join(dir, 'changelog.d/oops.md'), '- No type.');
    assert.throws(() => run('check'), /oops\.md/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
