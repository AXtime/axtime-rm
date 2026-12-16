// SPDX-License-Identifier: AGPL-3.0-only

// Text for the Server settings page.

/**
 * The computer, in words: "Raspberry Pi or Linux (ARM64)", "Mac (Apple silicon)", "Windows (x64)".
 * @param {{ platform: string, arch: string }} install
 */
export function computerText({ platform, arch }) {
  if (platform === 'darwin') return `Mac (${arch === 'arm64' ? 'Apple silicon' : 'Intel'})`;
  if (platform === 'win32') return `Windows (${arch})`;
  if (platform === 'linux') {
    return arch === 'arm64' ? 'Raspberry Pi or Linux (ARM64)' : `Linux (${arch})`;
  }
  return `${platform} (${arch})`;
}

/**
 * How AXti.me runs on it.
 * @param {{ packaged: boolean, service: boolean }} install
 */
export function runsText({ packaged, service }) {
  if (!packaged) return 'From a source checkout (npm start)';
  return service ? 'Installed as a service: starts with the computer' : 'Started by hand';
}

/** @param {number} bytes */
export function megabytes(bytes) {
  return `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}

/**
 * Bytes as people read disk sizes: GB above 1 GB, else MB (phase-13, photo disk use).
 * @param {number} bytes
 */
export function diskSize(bytes) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes <= 0) return '0 MB';
  return megabytes(bytes);
}

/**
 * The photo line on Server settings (phase-13).
 * @param {{ photos: number, bytes: number, freeBytes: number }} photos
 */
export function photoUseText({ photos, bytes, freeBytes }) {
  const held =
    photos === 0
      ? 'No photos'
      : `${photos} ${photos === 1 ? 'photo' : 'photos'}, ${diskSize(bytes)}`;
  return `${held}; ${diskSize(freeBytes)} free on this disk`;
}

/**
 * How far a download is, 0–100.
 * @param {{ received: number, total: number }} download
 */
export function percent({ received, total }) {
  return total > 0 ? Math.min(100, Math.floor((received * 100) / total)) : 0;
}

/** Pre-releases are offered by default when this copy is one itself (`3.0.0-alpha.2`). @param {string} version */
export function isPrerelease(version) {
  return version.includes('-');
}

/**
 * The computer's details as plain text, for a bug report (Server settings, This computer).
 * @param {Pick<import('./api/server.js').ServerInfo, 'version' | 'build' | 'dataDir' | 'node' | 'install' | 'photos'>} info
 */
export function supportText(info) {
  return [
    `AXti.me RM ${info.version}${info.build ? ` (${info.build.commit}, ${info.build.target})` : ''}`,
    `Computer: ${computerText(info.install)}`,
    `Runs: ${runsText(info.install)}`,
    `Node.js: ${info.node}`,
    `Data folder: ${info.dataDir}`,
    `Disk: ${photoUseText(info.photos)}`,
  ].join('\n');
}
