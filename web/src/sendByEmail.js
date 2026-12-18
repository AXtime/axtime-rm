// SPDX-License-Identifier: AGPL-3.0-only

// Download and email (Chris, 2026-12-18): the mail a club sends with a downloaded recording when
// its RM isn't connected to the club on live.axti.me. The server fills in the draft.

/**
 * A mailto link for the draft.
 * @param {import('./api/timerTest.js').EmailDraft} draft
 */
export function mailtoUrl(draft) {
  return `mailto:${draft.to}?subject=${encodeURIComponent(draft.subject)}&body=${encodeURIComponent(draft.body)}`;
}

/**
 * Opens the mail a moment after a download has started, so the file is there to attach.
 * @param {import('./api/timerTest.js').EmailDraft | null | undefined} draft
 */
export function openMail(draft) {
  if (!draft) return;
  const href = mailtoUrl(draft);
  setTimeout(() => {
    const a = document.createElement('a');
    a.href = href;
    a.click();
  }, 400);
}
