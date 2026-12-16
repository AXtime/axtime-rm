# Changelog entries

Each pull request that changes something people would notice adds **one small file here** instead of editing [CHANGELOG.md](../CHANGELOG.md). Two PRs never touch the same file, so they never conflict over the changelog.

## Adding an entry
Name the file `<short-name>.<type>.md`, where `<type>` is the Keep a Changelog section it belongs in:

| Type | For |
|---|---|
| `added` | new features |
| `changed` | changes to how something works or looks |
| `deprecated` | features that will go away |
| `removed` | features taken out |
| `fixed` | bug fixes |
| `security` | security fixes |

Start the name with the issue or PR number when you know it (`216-run-group-prompt.added.md`), or anything short and unique (`usb-drive-sizes.fixed.md`). Lowercase letters, digits, `-`, `_` and `.` only.

Write the entry as it should read in the changelog: one list item, in the same style as the ones there (a bold lead-in, then what users see):

```markdown
- **Drive sizes:** a USB drive's free space reads in GB or TB (it said "1073741824.0 MB free" on a big disk).
```

A file may hold more than one list item when one PR makes changes of the same type. If a PR makes changes of two types, add two files. To change an entry before release, edit its file.

`npm run changelog` shows every waiting entry as it will read in CHANGELOG.md, and `npm run check` fails on a file with a wrong name or no text.

## At release time
The release PR runs `npm run changelog:release -- <version>` (add `--date YYYY-MM-DD` for a date other than today). It writes every file here under `## [<version>] - <date>` in CHANGELOG.md, grouped by type with the newest entry first, and deletes the files. Then write the version's short intro under its heading and commit both (`git add -A CHANGELOG.md changelog.d`).

Every file in this folder is unreleased, by definition. If more PRs merge while the release PR is open, merge `main` into it and run the same command again: their entries join the version's sections and nothing already there changes.
