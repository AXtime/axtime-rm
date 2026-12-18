// SPDX-License-Identifier: AGPL-3.0-only
import * as v from 'valibot';

/** Longest announcement: it has to read at a glance on a phone and on the paddock TV. */
export const ANNOUNCEMENT_MAX = 280;

/** How long screens may show one, in minutes. */
export const SHOW_MINUTES = /** @type {const} */ ([30, 120, 720]);

/**
 * Which announcement to remove, beside its id: after a backup is restored, an id can come round
 * again, so an old page must not take off a newer message.
 */
export const RemoveAnnouncementSchema = v.object({
  at: v.pipe(
    v.string('Say when it was sent'),
    v.toNumber('Say when it was sent'),
    v.integer('Say when it was sent'),
  ),
});

export const AnnouncementSchema = v.object({
  text: v.pipe(
    v.string('Write a message'),
    // One line everywhere it shows, whatever was pasted in.
    v.transform((s) => s.replace(/\s+/g, ' ').trim()),
    v.minLength(1, 'Write a message'),
    v.maxLength(ANNOUNCEMENT_MAX, `Use at most ${ANNOUNCEMENT_MAX} characters`),
  ),
  runGroupId: v.optional(v.nullable(v.pipe(v.number(), v.integer('Choose a run group'))), null),
  showMinutes: v.optional(v.picklist(SHOW_MINUTES, 'Choose how long to show it'), 30),
});
