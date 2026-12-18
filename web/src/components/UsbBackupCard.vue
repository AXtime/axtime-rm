<!-- SPDX-License-Identifier: AGPL-3.0-only -->
<!-- USB live backup (phase 12, P12.4): choose a drive and a folder on it (or type a folder's
     whole path, for a drive the list misses), see how it's going, remove it safely or turn it
     off. A drive that holds another computer's backup is only overwritten after asking.
     A drive with a backup on it can be restored from (P12.5): the page asks for RESTORE. -->
<script setup>
import { HardDrive, RefreshCw, RotateCcw, Usb } from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ApiError } from '../api/client.js';
import * as usbApi from '../api/usbBackup.js';
import { sizeText } from '../backups.js';
import { useConfirmStore } from '../stores/confirm.js';
import { useToastsStore } from '../stores/toasts.js';
import { useUsbBackupStore } from '../stores/usbBackup.js';
import {
  BACKUP_FOLDER,
  folderOnDrive,
  usbBackupText,
  usbStatusText,
  usbWarningText,
} from '../usbBackup.js';
import FormField from './FormField.vue';

const props = defineProps({
  /** Raise it to look for drives again (after a restore). */
  reload: { type: Number, default: 0 },
  pageBusy: { type: Boolean, default: false },
});
const emit = defineEmits(['restore']);

const usb = useUsbBackupStore();
const toasts = useToastsStore();
const confirm = useConfirmStore();
/** @type {import('vue').Ref<import('../api/usbBackup.js').UsbDrive[]>} */
const drives = ref([]);
const loadingDrives = ref(false);
const busy = ref(false);

const status = computed(() => usb.status);
const on = computed(() => Boolean(status.value?.enabled));
/** Where the drive in use is mounted. Drives are told apart by where they are mounted, never by
 * name (two sticks can share one). */
const inUsePath = computed(() => (status.value?.enabled ? status.value.drivePath : null));
/** The folder in use, as a name on its drive. */
const inUseName = computed(() =>
  status.value?.folder && inUsePath.value
    ? folderOnDrive(status.value.folder, inUsePath.value)
    : null,
);
/** The folder made on a drive chosen below. */
const folderName = ref(BACKUP_FOLDER);
const folderError = ref('');
/** A folder typed in full, for a drive the list misses or a network drive. */
const otherFolder = ref('');
const otherError = ref('');
// The field starts with the folder in use, so its drive shows as in use.
watch(
  inUseName,
  (name) => {
    if (name) folderName.value = name;
  },
  { immediate: true },
);
/** Folder names are compared as the server reads them: slashes either way, spaces trimmed. */
const sameName = (/** @type {string} */ a, /** @type {string | null} */ b) =>
  b !== null && folderOnDrive(a, '') === folderOnDrive(b, '');
/** @param {import('../api/usbBackup.js').UsbDrive} drive */
const inUse = (drive) => inUsePath.value === drive.path && sameName(folderName.value, inUseName.value);

async function loadDrives() {
  loadingDrives.value = true;
  try {
    drives.value = (await usbApi.listUsbDrives()).drives;
  } catch (err) {
    toasts.error(err instanceof Error ? err.message : String(err));
  } finally {
    loadingDrives.value = false;
  }
}

/** @type {(() => void) | undefined} */
let stop;
onMounted(() => {
  stop = usb.watch();
  loadDrives();
});
onBeforeUnmount(() => stop?.());
watch(() => props.reload, loadDrives);

/**
 * @param {() => Promise<{ status: import('../api/usbBackup.js').UsbBackupStatus }>} call
 * @param {import('vue').Ref<string>} [fieldError] Where a problem with the folder is shown.
 */
async function act(call, fieldError) {
  busy.value = true;
  if (fieldError) fieldError.value = '';
  try {
    usb.set((await call()).status);
    return true;
  } catch (err) {
    const folderProblem = err instanceof ApiError ? err.fields?.folder : undefined;
    if (fieldError && folderProblem) fieldError.value = folderProblem;
    else toasts.error(err instanceof Error ? err.message : String(err));
    return false;
  } finally {
    busy.value = false;
  }
}

/** @param {import('../api/usbBackup.js').UsbDrive} drive */
async function use(drive) {
  const where = { drive: drive.path, folder: folderName.value };
  if (await act(() => usbApi.chooseUsbFolder(where), folderError)) {
    toasts.success(`Keeping a live copy on ${drive.label}`);
  }
}

async function useOther() {
  const where = { folder: otherFolder.value };
  if (await act(() => usbApi.chooseUsbFolder(where), otherError)) {
    toasts.success(`Keeping a live copy in ${status.value?.folder ?? otherFolder.value}`);
  }
}

async function replace() {
  const ok = await confirm.ask({
    title: 'Replace the backup on this drive?',
    message:
      'It holds a live backup from another computer. Replacing it deletes that copy. Keep it if you might need to restore from it.',
    confirmLabel: 'Replace it',
    danger: true,
  });
  const folder = status.value?.folder;
  if (!ok || !folder) return;
  const drive = inUsePath.value;
  await act(() =>
    usbApi.chooseUsbFolder(
      drive ? { drive, folder: folderOnDrive(folder, drive) } : { folder },
      true,
    ),
  );
}

async function removeSafely() {
  busy.value = true;
  try {
    const { status: next, safe } = await usbApi.removeUsbSafely();
    usb.set(next);
    if (safe) toasts.success('Everything is on the drive. You can pull it out now.');
    else toasts.error(next.message);
  } catch (err) {
    toasts.error(err instanceof Error ? err.message : String(err));
  } finally {
    busy.value = false;
  }
}

async function turnOff() {
  const ok = await confirm.ask({
    title: 'Turn off the USB backup?',
    message: 'Nothing more is copied to the drive. What is on it stays there.',
    confirmLabel: 'Turn off',
  });
  if (ok) await act(usbApi.turnOffUsbBackup);
}

const when = (/** @type {number} */ ms) =>
  new Date(ms).toLocaleTimeString(undefined, { timeStyle: 'medium' });
</script>

<template>
  <section id="usb-backup" class="card stack usb" aria-labelledby="usb-title" data-testid="usb-backup">
    <h2 id="usb-title"><Usb :size="20" aria-hidden="true" /> USB live backup</h2>
    <p class="muted">
      Keeps a copy of everything on a USB drive as it happens, so if this computer fails, another
      one can carry on from the drive. Use a good USB stick or a small USB SSD, formatted exFAT, and
      leave it plugged in all day. Any drive name works.
    </p>

    <template v-if="status">
      <p
        role="status"
        :class="{ alert: status.warning }"
        data-testid="usb-backup-status"
      >
        <strong>{{ on ? status.drive : 'Off' }}</strong>
        <span v-if="on">: {{ status.warning ? usbWarningText(status) : usbStatusText(status) }}</span>
        <span v-if="on && status.copiedAt" class="muted small"> Last copied {{ when(status.copiedAt) }}.</span>
        <br v-if="on && status.drivePath" />
        <span v-if="on && status.drivePath" class="muted small" data-testid="usb-backup-folder">In {{ status.folder }}</span>
      </p>
      <p v-if="on && status.sameDisk" class="alert small" data-testid="usb-same-disk">
        This folder is on the same disk as this computer’s data, so it won’t help if this computer
        fails. Choose a folder on a USB drive or another disk.
      </p>
      <div v-if="on" class="row">
        <button
          v-if="status.problem?.code === 'foreign'"
          class="btn btn-danger"
          type="button"
          :disabled="busy"
          @click="replace"
        >
          Replace the backup on it
        </button>
        <button
          v-if="status.state !== 'removed-safely'"
          class="btn"
          type="button"
          :disabled="busy"
          @click="removeSafely"
        >
          Stop and remove safely
        </button>
        <button class="btn" type="button" :disabled="busy" @click="turnOff">Turn off</button>
      </div>
    </template>

    <h3>Drives on this computer</h3>
    <FormField
      v-model="folderName"
      class="folder"
      label="Folder on the drive"
      :error="folderError"
      hint="Made on the drive you choose below. Use / for a folder inside another, like Club/Live backup."
      data-testid="usb-folder-name"
    />
    <p v-if="loadingDrives" class="muted">Looking for drives…</p>
    <p v-else-if="drives.length === 0" class="muted">
      No USB drive found. Plug one in, then check again.
    </p>
    <ul v-else class="drives" data-testid="usb-drives">
      <li v-for="d in drives" :key="d.path" class="drive">
        <HardDrive :size="18" aria-hidden="true" />
        <span class="drive-name">
          <strong>{{ d.label }}</strong>
          <span class="muted small">
            <template v-if="d.freeBytes !== null"> {{ sizeText(d.freeBytes) }} free</template>
          </span>
          <span v-if="d.backup" class="muted small" data-testid="usb-drive-backup">{{ usbBackupText(d.backup) }}</span>
        </span>
        <button
          v-if="d.backup && inUsePath !== d.path && d.backup.folder !== status?.folder"
          class="btn"
          type="button"
          :disabled="busy || props.pageBusy"
          @click="emit('restore', d)"
        >
          <RotateCcw :size="16" aria-hidden="true" /> Restore<span class="visually-hidden"> the backup on {{ d.label }}</span>
        </button>
        <button
          class="btn"
          type="button"
          :disabled="busy || props.pageBusy || inUse(d)"
          @click="use(d)"
        >
          {{ inUse(d) ? 'In use' : 'Use this drive' }}<span class="visually-hidden"> {{ d.label }}</span>
        </button>
      </li>
    </ul>
    <p>
      <button class="btn" type="button" :disabled="loadingDrives" @click="loadDrives">
        <RefreshCw :size="16" aria-hidden="true" /> Check again
      </button>
    </p>

    <details class="other" :open="on && !status?.drivePath">
      <summary>Drive not listed? Type a folder’s whole path</summary>
      <form class="stack" @submit.prevent="useOther">
        <FormField
          v-model="otherFolder"
          label="Folder"
          :error="otherError"
          hint="For example /media/pi/STICK/AXtime Backup, /Volumes/STICK/AXtime Backup or E:\AXtime Backup. The folder is made if it isn’t there; the drive must be."
          autocomplete="off"
          data-testid="usb-other-folder"
        />
        <p class="row">
          <button
            class="btn"
            type="submit"
            :disabled="busy || props.pageBusy || !otherFolder.trim() || otherFolder.trim() === status?.folder"
          >
            {{ otherFolder.trim() && otherFolder.trim() === status?.folder ? 'In use' : 'Use this folder' }}
          </button>
        </p>
      </form>
    </details>
  </section>
</template>

<style scoped>
.usb {
  max-width: 48rem;
}
.usb h2 {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.row {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.drives {
  list-style: none;
  margin: 0;
  padding: 0;
}
.drive {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  padding: var(--space-1) 0;
  border-bottom: var(--border-width) solid var(--color-border);
}
.drive-name {
  flex: 1;
  display: flex;
  flex-direction: column;
}
.small {
  font-size: var(--font-size-1);
}
.folder {
  max-width: 28rem;
}
.other summary {
  cursor: pointer;
  font-weight: 600;
}
.other form {
  margin-top: var(--space-2);
  max-width: 36rem;
}
</style>
