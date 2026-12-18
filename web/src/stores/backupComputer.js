// SPDX-License-Identifier: AGPL-3.0-only
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import * as api from '../api/backupComputer.js';

/** The backup computer copies within a second: its own strip checks often. */
const STANDBY_POLL_MS = 2000;
const MAIN_POLL_MS = 5000;

/**
 * What this computer is in a pair (phase 12, P12.7), and how the copy is doing. The role is read
 * once before the first page (a backup computer opens its read-only screens without sign-in);
 * the health is checked every few seconds while a screen that shows it is open: on a backup
 * computer from the public state, on the main computer from the signed-in status.
 */
export const useBackupComputerStore = defineStore('backupComputer', () => {
  /** @type {import('vue').Ref<'single' | 'primary' | 'standby' | null>} */
  const role = ref(null);
  /** @type {import('vue').Ref<string | null>} */
  const peerName = ref(null);
  /** @type {import('vue').Ref<import('../backupComputer.js').BackupHealth | null>} */
  const health = ref(null);
  /** @type {import('vue').Ref<{ id: number, name: string, clubShort: string } | null>} */
  const liveEvent = ref(null);
  /** @type {import('vue').Ref<import('../backupComputer.js').RoleNotice | null>} */
  const notice = ref(null);
  /** @type {import('vue').Ref<import('../api/backupComputer.js').BackupState['takeOver']>} */
  const takeOver = ref(null);
  /** @type {Promise<void> | null} */
  let first = null;
  let watchers = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;

  async function loadState() {
    try {
      const state = await api.getBackupState();
      role.value = state.role;
      peerName.value = state.peerName;
      notice.value = state.notice ?? null;
      takeOver.value = state.takeOver ?? null;
      if (state.role === 'standby') {
        health.value = state.health;
        liveEvent.value = state.liveEvent ?? null;
      }
    } catch {
      // An older server, or away: carry on as a single computer.
      role.value ??= 'single';
    }
  }

  /** Before the first page: reads the role once. */
  function ensureLoaded() {
    first ??= loadState();
    return first;
  }

  async function load() {
    await loadState();
    if (role.value !== 'primary') {
      if (role.value === 'single') health.value = null;
      return;
    }
    try {
      const { status } = await api.getBackupComputer();
      health.value = status.health ?? null;
      peerName.value = status.peer?.name ?? null;
    } catch {
      // Signed out: the main computer's health is for its staff.
      health.value = null;
    }
  }

  /** Starts checking; returns the function that stops this watcher. */
  function watch() {
    watchers++;
    if (watchers === 1) {
      // Each wait is chosen after the check, so a pairing made meanwhile changes the pace.
      const tick = async () => {
        if (document.visibilityState === 'visible') await load();
        if (watchers > 0) {
          timer = setTimeout(tick, role.value === 'standby' ? STANDBY_POLL_MS : MAIN_POLL_MS);
        }
      };
      tick();
    }
    return () => {
      watchers--;
      if (watchers === 0) clearTimeout(timer);
    };
  }

  const isBackup = computed(() => role.value === 'standby');
  return {
    role,
    peerName,
    health,
    liveEvent,
    notice,
    takeOver,
    isBackup,
    ensureLoaded,
    load,
    watch,
  };
});
