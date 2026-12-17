# Event-day recording fixtures

Recorded event days (phase 17, [`conversion/phase-17-event-recording.md`](../../../../conversion/phase-17-event-recording.md)), anonymized. [`server/test/recordings.test.js`](../../recordings.test.js) replays each one on this RM, as fast as it can, and fails with the replay's report when the results differ at any checkpoint or at the end.

## Files

| Fixture | Where it came from | What happens |
|---|---|---|
| `demo-day.axtrec` | [`scripts/make-demo-recording.js`](../../../../scripts/make-demo-recording.js): the demo club (made-up people), today's event half way through its first heat | The event goes live, then 24 timed runs: starts and finishes as JaCircuits Chrono bytes on a fake serial port, cars queued by the Car Queuer, cones from the Cone Counter, a DNF and a rerun from the Time Keeper, then a finish typed by hand and reset |

## Adding one

Only an **anonymized** recording may be a fixture (AGENTS.md §2.10): the one from **Download anonymized** on the event page, never the full one.

```sh
node scripts/import-recording.js <file.axtrec> --name <scenario>
```

The script refuses a recording whose manifest doesn't say `"anonymized": true`, one that still holds a name that isn't a made-up one (`Member 001`, `Driver 002`, `Worker 003`), a contact detail, member number, note or CSV body, and one that doesn't replay **same** here. It also refuses files over 2 MB: trim the day or choose a shorter one. `--refresh` replaces a fixture of the same name.

The check knows the names RM keeps in its own columns and body fields. Before committing a club's real day, still open it (`axtime replay <file> --serve`) and look for a name typed somewhere unexpected, such as an event name.

A real club day is added once a club sends one and Chris picks it.

## When one fails

Read the report: it names the first input whose results differ (for example `PUT /runs/:id/cones (cone_counter)`) and the driver and fields that changed. Then:

- **Not intended:** it's a bug in the change; fix the code.
- **Intended** (a scoring rule fixed on purpose): explain it in [`KNOWN_DIFFERENCES.md`](KNOWN_DIFFERENCES.md) and the PR (AGENTS.md §2.11), then record the scenario again and import it with `--refresh`. For `demo-day`: `node scripts/make-demo-recording.js --out /tmp/demo-day.axtrec`, then `node scripts/import-recording.js /tmp/demo-day.axtrec --name demo-day --refresh`.

A recording made by a newer RM (a later migration than this one knows) can't be read here; one from an older RM is migrated forward on replay.
