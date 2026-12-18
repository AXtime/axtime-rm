<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- On a backup computer, over every page (phase 12, P12.7): what it is, how its copy is doing,
     and the switch between its read-only Time Keeper and the announcer for the live event. Once
     contact with the main computer is lost it grows into the lost-contact panel with Take over
     (P12.8b); while the main computer still answers, "take over anyway" stays one tap away. -->
<script setup>
import { CopyCheck, X } from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { backupHealthLine, noticeLine, rememberBackupScreen } from '../backupComputer.js';
import { useBackupComputerStore } from '../stores/backupComputer.js';
import TakeOverDialog from './TakeOverDialog.vue';

const backup = useBackupComputerStore();
const route = useRoute();
/** @type {(() => void) | undefined} */
let stop;
// Follows the role, so a computer paired while this page is open starts checking too.
watch(
  () => backup.isBackup,
  (on) => {
    if (on && !stop) stop = backup.watch();
    if (!on && stop) {
      stop();
      stop = undefined;
    }
  },
  { immediate: true },
);
onBeforeUnmount(() => stop?.());

const line = computed(() =>
  backupHealthLine(backup.health, backup.peerName ?? 'the main computer'),
);
const base = computed(() =>
  backup.liveEvent
    ? `/c/${backup.liveEvent.clubShort}/events/${backup.liveEvent.id}`
    : null,
);
const showing = computed(() => (route.name === 'event-announcer' ? 'announcer' : 'time-keeper'));

const mainName = computed(() => backup.peerName ?? 'the main computer');
const offered = computed(() => backup.isBackup && backup.takeOver?.offered === true);
// While the main computer still answers (or hasn't been heard since this one started), it may
// still be unable to time: take over anyway, with typed TAKE OVER. Never without a copy.
const anywayOffered = computed(
  () =>
    backup.isBackup &&
    !offered.value &&
    ['talking', 'never-heard', 'problem'].includes(backup.takeOver?.reason ?? ''),
);
const lostAt = computed(() => {
  const at = backup.takeOver?.heardAt ?? backup.health?.heardAt ?? null;
  return at
    ? new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })
    : null;
});
const dialogOpen = ref(false);
const anyway = ref(false);
/** @param {boolean} isAnyway */
function openTakeOver(isAnyway) {
  anyway.value = isAnyway;
  dialogOpen.value = true;
}

// One beep when contact is lost, so a busy table notices. Browsers keep sound off until someone
// has tapped or typed on the page, so the sound is made ready at the first tap or key.
watch(offered, (now, before) => {
  if (now && !before) beep();
});
/** @type {AudioContext | null} */
let audio = null;
function readyAudio() {
  try {
    audio ??= new AudioContext();
    if (audio.state === 'suspended') audio.resume().catch(() => {});
  } catch {
    // No sound here: the panel still shows.
  }
}
onMounted(() => {
  window.addEventListener('pointerdown', readyAudio, { once: true });
  window.addEventListener('keydown', readyAudio, { once: true });
});
onBeforeUnmount(() => {
  window.removeEventListener('pointerdown', readyAudio);
  window.removeEventListener('keydown', readyAudio);
  audio?.close().catch(() => {});
});
function beep() {
  readyAudio();
  if (!audio) return;
  try {
    const tone = audio.createOscillator();
    const gain = audio.createGain();
    tone.frequency.value = 880;
    gain.gain.value = 0.2;
    tone.connect(gain).connect(audio.destination);
    tone.start();
    tone.stop(audio.currentTime + 0.25);
  } catch {
    // No sound here: the panel still shows.
  }
}

// After this computer stood down (P12.8), the note says so until someone closes it here.
const NOTICE_SEEN_KEY = 'axtime.backupNoticeSeen';
const seenAt = ref(readSeen());
function readSeen() {
  try {
    return Number(localStorage.getItem(NOTICE_SEEN_KEY) ?? 0);
  } catch {
    return 0;
  }
}
const notice = computed(() =>
  backup.isBackup && backup.notice?.kind === 'rejoined' && backup.notice.at > seenAt.value
    ? noticeLine(backup.notice, mainName.value)
    : null,
);
function closeNotice() {
  const at = backup.notice?.at ?? Date.now();
  seenAt.value = at;
  try {
    localStorage.setItem(NOTICE_SEEN_KEY, String(at));
  } catch {
    // Private browsing: closed until the page loads again.
  }
}
</script>

<template>
  <div
    v-if="backup.isBackup"
    class="backup-strip"
    :class="`backup-strip-${line.tone}`"
    role="status"
    data-testid="backup-strip"
  >
    <CopyCheck :size="18" aria-hidden="true" />
    <p class="backup-strip-text">
      <strong>Backup computer</strong>
      <span>{{ line.text }}</span>
      <span v-if="backup.liveEvent" class="backup-strip-event">· {{ backup.liveEvent.name }}</span>
    </p>
    <button
      v-if="anywayOffered"
      class="btn-link backup-strip-anyway"
      type="button"
      data-testid="take-over-anyway"
      @click="openTakeOver(true)"
    >{{ mainName }} can’t time? Take over anyway</button>
    <nav v-if="base" class="backup-strip-switch" aria-label="Backup screen">
      <RouterLink
        :to="`${base}/time-keeper`"
        :aria-current="showing === 'time-keeper' ? 'page' : undefined"
        @click="rememberBackupScreen('time-keeper')"
      >Time Keeper</RouterLink>
      <RouterLink
        :to="`${base}/announcer`"
        :aria-current="showing === 'announcer' ? 'page' : undefined"
        @click="rememberBackupScreen('announcer')"
      >Announcer</RouterLink>
    </nav>
    <div v-if="offered" class="backup-strip-panel" role="alert" data-testid="backup-lost-contact">
      <p>
        <strong>Lost contact with {{ mainName }}<template v-if="lostAt"> at {{ lostAt }}</template>.</strong>
        If it has stopped, take over here.
      </p>
      <button class="btn btn-danger" type="button" data-testid="take-over-open" @click="openTakeOver(false)">
        Take over…
      </button>
    </div>
    <div v-if="notice" class="backup-strip-panel" :class="`backup-strip-notice-${notice.tone}`" data-testid="backup-notice">
      <p>
        {{ notice.text }}
        <template v-if="notice.kept"><br /><strong>{{ notice.kept }}</strong></template>
      </p>
      <button class="icon-btn" type="button" aria-label="Close" @click="closeNotice">
        <X :size="18" aria-hidden="true" />
      </button>
    </div>
    <TakeOverDialog v-model:open="dialogOpen" :anyway="anyway" />
  </div>
</template>

<style scoped>
.backup-strip {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2) var(--space-3);
  padding: var(--space-1) var(--space-4);
  font-size: var(--font-size-1);
  background: var(--color-surface-2);
  border-bottom: var(--border-width) solid var(--color-border);
}
.backup-strip > svg {
  flex: none;
}
.backup-strip-ok > svg {
  color: var(--color-ok);
}
.backup-strip-info > svg,
.backup-strip-muted > svg {
  color: var(--color-text-muted);
}
.backup-strip-warn {
  background: var(--color-warn-soft);
}
.backup-strip-danger {
  background: var(--color-danger-soft);
  border-bottom-color: var(--color-danger);
}
.backup-strip-danger > svg {
  color: var(--color-danger);
}
.backup-strip-text {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin: 0;
  flex: 1 1 auto;
}
.backup-strip-event {
  color: var(--color-text-muted);
}
.backup-strip-anyway {
  font-size: var(--font-size-1);
}
.backup-strip-panel {
  flex: 1 0 100%;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2) var(--space-3);
  padding: var(--space-2) 0;
  font-size: var(--font-size-2);
}
.backup-strip-panel p {
  margin: 0;
}
.backup-strip-switch {
  display: flex;
  gap: var(--space-1);
}
.backup-strip-switch a {
  padding: var(--space-1) var(--space-2);
  border: var(--border-width) solid var(--color-border);
  border-radius: var(--radius-pill);
  color: var(--color-text);
  text-decoration: none;
}
.backup-strip-switch a[aria-current='page'] {
  background: var(--color-accent);
  border-color: var(--color-accent);
  color: var(--color-accent-text);
}
</style>
