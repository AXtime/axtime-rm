<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- Server settings, Overview: one tile per thing that must be right on race day (the timer, the
     backups, the USB live backup, updates, disk space, clubs), each with what to do next. It reads
     the same APIs as the pages it links to, and asks GitHub nothing. -->
<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import * as backupComputerApi from '../../api/backupComputer.js';
import * as backupsApi from '../../api/backups.js';
import { ApiError } from '../../api/client.js';
import * as hardwareApi from '../../api/hardware.js';
import * as serverApi from '../../api/server.js';
import * as usbApi from '../../api/usbBackup.js';
import PageHeader from '../../components/PageHeader.vue';
import ServerShell from '../../components/ServerShell.vue';
import {
  backupComputerTile,
  backupTile,
  clubsTile,
  diskTile,
  timerTile,
  updatesTile,
  usbTile,
} from '../../serverOverview.js';
import { useAuthStore } from '../../stores/auth.js';
import { useClubsStore } from '../../stores/clubs.js';

const auth = useAuthStore();
const clubs = useClubsStore();
const owner = computed(() => auth.can('backups.manage'));

/** @type {import('vue').Ref<import('../../api/server.js').ServerInfo | null>} */
const info = ref(null);
const error = ref('');
/** @type {import('vue').Ref<import('../../api/hardware.js').HardwareReply | null>} */
const hardware = ref(null);
const timerLocked = ref(false);
/** @type {import('vue').Ref<import('../../api/backups.js').Backup[] | null>} */
const backups = ref(null);
const backupsUnread = ref(false);
/** @type {import('vue').Ref<import('../../api/usbBackup.js').UsbBackupStatus | null>} */
const usb = ref(null);
/** @type {import('vue').Ref<import('../../api/backupComputer.js').BackupComputerStatus | null>} */
const backupComputer = ref(null);
const making = ref(false);
const now = ref(Date.now());

/** @param {unknown} err */
const message = (err) => (err instanceof Error ? err.message : String(err));

const liveEvent = computed(() => info.value?.eventsNow.find((e) => e.isLive) ?? null);
const liveLink = computed(() => {
  const live = hardware.value?.live;
  return live?.clubShort ? `/c/${live.clubShort}/events/${live.id}` : '';
});

const tiles = computed(() => {
  if (!info.value) return [];
  /** @type {{ key: string, title: string, tile: import('../../serverOverview.js').Tile, to: string, action: string }[]} */
  const list = [
    {
      key: 'timer',
      title: 'Timer',
      tile: timerTile(hardware.value, { locked: timerLocked.value }),
      to: '/server/timer',
      action: 'Timer settings',
    },
  ];
  if (owner.value) {
    list.push(
      {
        key: 'backups',
        title: 'Backups',
        tile: backupsUnread.value
          ? { tone: 'muted', value: 'Can’t be read', detail: 'Try again in a moment.' }
          : backups.value
            ? backupTile(backups.value, now.value)
            : { tone: 'muted', value: 'Loading…', detail: '' },
        to: '/server/backups',
        action: 'All backups',
      },
      {
        key: 'usb',
        title: 'USB live backup',
        tile: usbTile(usb.value),
        to: '/server/backups#usb-backup',
        action: usb.value?.enabled ? 'USB backup' : 'Set up USB backup',
      },
      {
        key: 'backup-computer',
        title: 'Backup computer',
        tile: backupComputerTile(backupComputer.value),
        to: '/server/backups#backup-computer',
        action: backupComputer.value?.peer ? 'Backup computer' : 'Pair a backup computer',
      },
    );
  }
  list.push(
    {
      key: 'updates',
      title: 'Updates',
      tile: updatesTile(info.value),
      to: '/server/updates',
      action: 'Updates',
    },
    {
      key: 'disk',
      title: 'Disk and photos',
      tile: diskTile(info.value.photos),
      to: '/server/computer',
      action: 'This computer',
    },
  );
  if (auth.can('clubs.create')) {
    list.push({
      key: 'clubs',
      title: 'Clubs',
      tile: clubsTile(clubs.items),
      to: '/server/clubs',
      action: 'Clubs',
    });
  }
  return list;
});

async function loadHardware() {
  try {
    hardware.value = await hardwareApi.getHardware();
    timerLocked.value = false;
  } catch (err) {
    hardware.value = null;
    timerLocked.value = err instanceof ApiError && err.status === 403;
  }
}

async function loadBackups() {
  if (!owner.value) return;
  const [list, status, pair] = await Promise.allSettled([
    backupsApi.listBackups(),
    usbApi.getUsbBackup(),
    backupComputerApi.getBackupComputer(),
  ]);
  // A failed read must not look like "No backups yet".
  backupsUnread.value = list.status === 'rejected';
  if (list.status === 'fulfilled') backups.value = list.value.items;
  usb.value = status.status === 'fulfilled' ? status.value.status : null;
  backupComputer.value = pair.status === 'fulfilled' ? pair.value.status : null;
}

async function load() {
  now.value = Date.now();
  try {
    info.value = await serverApi.fetchServerInfo();
  } catch (err) {
    error.value = message(err);
    return;
  }
  await Promise.all([loadHardware(), loadBackups(), clubs.load().catch(() => {})]);
}

async function makeBackup() {
  making.value = true;
  try {
    await backupsApi.createBackup();
    await loadBackups();
    now.value = Date.now();
  } catch (err) {
    error.value = message(err);
  } finally {
    making.value = false;
  }
}

// The timer and the USB copy change by themselves, so the tiles are read again every 15 s while
// the page is open and visible.
/** @type {ReturnType<typeof setInterval> | undefined} */
let timer;
onMounted(async () => {
  await load();
  timer = setInterval(() => {
    if (document.visibilityState === 'visible' && info.value) {
      now.value = Date.now();
      loadHardware();
      loadBackups().catch(() => {});
    }
  }, 15000);
});
onBeforeUnmount(() => clearInterval(timer));
</script>

<template>
  <ServerShell>
    <section class="stack">
      <PageHeader title="Server settings" description="This computer, where AXti.me RM runs. Everything here is shared by every club." />
      <p v-if="error" class="alert" role="alert">{{ error }}</p>
      <p v-else-if="!info" class="muted">Loading…</p>

      <p v-if="liveEvent" class="live-note" data-testid="server-live">
        <span class="dot" aria-hidden="true" />
        <span>
          <strong>{{ liveEvent.name }} is live.</strong> The timer feeds it, and upgrades wait until
          it is over.
        </span>
        <RouterLink v-if="liveLink" :to="liveLink">Open the event</RouterLink>
      </p>

      <ul v-if="info" class="tiles" data-testid="server-tiles">
        <li
          v-for="t in tiles"
          :key="t.key"
          class="tile card"
          :class="`tone-${t.tile.tone}`"
          :data-testid="`tile-${t.key}`"
        >
          <h2 class="tile-title">{{ t.title }}</h2>
          <p class="tile-value" data-testid="tile-value">
            <span class="tile-dot" aria-hidden="true" />{{ t.tile.value }}
          </p>
          <p class="tile-detail">{{ t.tile.detail }}</p>
          <div class="tile-actions">
            <button
              v-if="t.key === 'backups'"
              class="btn btn-primary"
              type="button"
              :disabled="making"
              data-testid="overview-make-backup"
              @click="makeBackup"
            >
              {{ making ? 'Making a backup…' : 'Make a backup now' }}
            </button>
            <RouterLink class="btn" :to="t.to">{{ t.action }}</RouterLink>
          </div>
        </li>
      </ul>
    </section>
  </ServerShell>
</template>

<style scoped>
.live-note {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2) var(--space-3);
  padding: var(--space-3) var(--space-4);
  border: var(--border-width) solid var(--color-accent);
  border-radius: var(--radius-2);
  background: var(--color-accent-soft);
}
.live-note a {
  margin-left: auto;
  font-weight: 600;
}
.dot,
.tile-dot {
  display: inline-block;
  width: 0.625rem;
  height: 0.625rem;
  border-radius: 50%;
  background: var(--color-accent);
  flex-shrink: 0;
}
.tiles {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 16rem), 1fr));
  gap: var(--space-4);
  margin-bottom: 0;
  padding: 0;
  list-style: none;
}
.tile {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.tile-title {
  margin: 0;
  font-size: var(--font-size-1);
  font-weight: 600;
  color: var(--color-text-muted);
}
.tile-value {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin: 0;
  font-size: var(--font-size-4);
  font-weight: 700;
  overflow-wrap: anywhere;
}
.tile-detail {
  margin: 0;
  font-size: var(--font-size-1);
  color: var(--color-text-muted);
  overflow-wrap: anywhere;
}
.tile-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin-top: auto;
  padding-top: var(--space-2);
}
.tile-dot {
  background: var(--color-text-muted);
}
.tone-ok .tile-dot {
  background: var(--color-ok);
}
.tone-ok .tile-value {
  color: var(--color-ok);
}
.tone-warn {
  border-color: var(--color-warn);
  background: var(--color-warn-soft);
}
.tone-warn .tile-dot {
  background: var(--color-warn);
}
.tone-warn .tile-detail {
  color: var(--color-text);
}
.tone-bad {
  border-color: var(--color-danger);
  background: var(--color-danger-soft);
}
.tone-bad .tile-dot {
  background: var(--color-danger);
}
.tone-bad .tile-value {
  color: var(--color-danger);
}
.tone-bad .tile-detail {
  color: var(--color-text);
}
</style>
