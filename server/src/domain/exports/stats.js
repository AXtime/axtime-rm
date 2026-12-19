// SPDX-License-Identifier: AGPL-3.0-only

// The stats pages as CSV (phase-18 P18.6). Counts and times only: the lists of no-shows and
// first-timers stay on the page; the TTOD holders and biggest improvers are names already on a
// results sheet.

import { seconds } from './results.js';

/** @param {number} ms A time, or empty when there is none. */
const time = (ms) => (ms > 0 ? seconds(ms) : '');
/** @param {{ name: string } | null | undefined} entry */
const who = (entry) => entry?.name ?? '';
/** @param {number | null} ms A moment, as an ISO time in UTC (the CSV has no time zone of its own). */
const at = (ms) => (ms === null ? '' : new Date(ms).toISOString());

/**
 * One event's stats, one number a row: section, stat, value.
 * @param {ReturnType<typeof import('../stats/eventReport.js').eventReport>} r
 * @returns {string[][]}
 */
export function eventStatsCsvRows(r) {
  /** @type {string[][]} */
  const rows = [['section', 'stat', 'value']];
  /** @param {string} section @param {string} stat @param {string | number} value */
  const add = (section, stat, value) => rows.push([section, stat, String(value)]);
  add('event', 'name', r.event.name);
  add('event', 'date', r.event.date);
  add('event', 'final', r.event.final ? 'yes' : 'no');
  const p = r.people;
  for (const [stat, value] of /** @type {[string, number][]} */ ([
    ['entries', p.entries],
    ['drivers', p.drivers],
    ['checked in', p.checkedIn],
    ['teched', p.teched],
    ['paid', p.paid],
    ['drove', p.showedUp],
    ['no runs', p.noRuns],
    ['no runs, checked in', p.noRunsCheckedIn],
    ['no runs, not checked in', p.noRunsNotCheckedIn],
    ['first-timers', p.firstTimers],
    ['rookies', p.rookies],
    ['ladies', p.ladies],
    ['fun', p.fun],
    ['members', p.members],
    ['non-members', p.nonMembers],
  ])) {
    add('people', stat, value);
  }
  for (const c of p.classes) add('class entries', c.name, c.count);
  for (const g of p.runGroups) add('run group entries', g.name, g.count);
  const n = r.runs;
  for (const [stat, value] of /** @type {[string, number][]} */ ([
    ['runs', n.runs],
    ['driver runs', n.driverRuns],
    ['runs per driver', n.runsPerDriver],
    ['cones', n.cones],
    ['cones per run', n.conesPerRun],
    ['runs per cone', n.runsPerCone],
    ['dnfs', n.dnfs],
    ['off course', n.offCourse],
    ['reruns', n.reruns],
  ])) {
    add('runs', stat, value);
  }
  for (const s of n.coneStations) add('cones by station', `station ${s.station}`, s.cones);
  const t = r.times;
  for (const [
    stat,
    value,
  ] of /** @type {[string, { entry: { name: string } | null, ms: number }][]} */ ([
    ['ttod', t.ttod],
    ['pax ttod', t.pax],
    ['men', t.mens],
    ['ladies', t.womens],
    ['fun', t.fun],
  ])) {
    if (value.ms > 0) add('times', stat, `${time(value.ms)} ${who(value.entry)}`.trim());
  }
  add('times', 'course time', time(t.courseTimeMs));
  for (const i of t.improvements) {
    add(
      'biggest improvements',
      who(i.entry),
      `${time(i.firstMs)} to ${time(i.bestMs)} (${seconds(i.gainMs)})`,
    );
  }
  for (const g of t.classGaps) add('class gap 1st to 2nd', g.group, seconds(Math.max(0, g.gapMs)));
  const f = r.flow;
  add('flow', 'first start', at(f.firstStart));
  add('flow', 'last finish', at(f.lastFinish));
  add('flow', 'runs per hour', f.runsPerHour);
  add('flow', 'longest gap seconds', f.longestGap ? Math.round(f.longestGap.ms / 1000) : 0);
  for (const h of f.heats) {
    add('flow', `heat ${h.session} runs`, h.runs);
    add('flow', `heat ${h.session} runs per hour`, h.runsPerHour);
    add('flow', `heat ${h.session} minutes`, Math.round(h.lengthMs / 60_000));
  }
  add('workers', 'assigned', r.workers.assigned);
  add('workers', 'checked in', r.workers.checkedIn);
  add('timer', 'times with no car', r.timer.unmatchedFinishes);
  add('timer', 'reset starts', r.timer.resetStarts);
  add('timer', 'reset finishes', r.timer.resetFinishes);
  add('timer', 'removed starts', r.timer.removedStarts);
  add('timer', 'hand-timed runs', r.timer.handTimed);
  if (r.weekend) {
    const w = r.weekend;
    add('weekend so far', 'days', w.days);
    add('weekend so far', 'entries', w.entries);
    add('weekend so far', 'drivers', w.drivers);
    add('weekend so far', 'runs', w.runs);
    add('weekend so far', 'cones', w.cones);
  }
  add('photos', 'event photos', r.photos.eventApproved);
  add('photos', 'car photos', r.photos.carPhotos);
  add('photos', 'waiting for review', r.photos.waiting);
  return rows;
}

/**
 * The club stats' event table, one event a row.
 * @param {ReturnType<typeof import('../stats/clubTrends.js').clubTrends>} trends
 * @returns {string[][]}
 */
export function clubStatsCsvRows(trends) {
  /** @type {string[][]} */
  const rows = [
    [
      'date',
      'event',
      'site',
      'entries',
      'drivers',
      'drove',
      'no runs',
      'first-timers',
      'runs',
      'cones',
      'dnfs',
      'runs per hour',
      'course time',
      'ttod',
      'ttod driver',
    ],
  ];
  for (const e of trends.events) {
    rows.push([
      e.date,
      e.name,
      e.location,
      String(e.entries),
      String(e.drivers),
      String(e.showedUp),
      String(e.noRuns),
      String(e.firstTimers),
      String(e.runs),
      String(e.cones),
      String(e.dnfs),
      String(e.runsPerHour),
      time(e.courseTimeMs),
      time(e.ttod?.ms ?? 0),
      e.ttod?.name ?? '',
    ]);
  }
  return rows;
}
