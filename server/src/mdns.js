// SPDX-License-Identifier: AGPL-3.0-only

// Answers "where is axtime.local?" on the local network (multicast DNS, phase-08 P8.4), so people
// can type http://axtime.local:5181 instead of an IP address. iPhones, Macs, Windows 10+ and most
// Linux machines ask this way; some Android phones don't, which is why the QR codes use the IP
// address. Uses the small pure-JS multicast-dns library; anything that goes wrong here is logged
// and leaves the server running. It also advertises a Bonjour service, `_axtime._tcp`, which the
// AXti.me iPhone and iPad app browses for, so volunteers can pick RM from a list.

import { networkInterfaces } from 'node:os';
import { addressesFacing, lanAddresses } from './lan.js';

/**
 * @typedef {object} MdnsQuestion
 * @property {string} name
 * @property {string} type
 */

/** The Bonjour service type the AXti.me app browses for (iOS plan, chunk A2). */
export const SERVICE_TYPE = '_axtime._tcp.local';
/** Asked by tools that list every service type on the network. */
const ALL_SERVICES = '_services._dns-sd._udp.local';

/**
 * What a Bonjour (DNS-SD) browser learns about us: the instance name it lists, the port, and a
 * few key=value strings so the app can tell an old RM before it connects.
 * @typedef {object} MdnsService
 * @property {string} instance One DNS label, no dots: `AXtime RM on laptop`.
 * @property {number} port
 * @property {string[]} txt For example `v=3.1.0`, `api=/api/v1`.
 * @property {number} [ttl] Seconds caches keep the PTR and TXT records (default 4500). Paired
 *   computers use 120 (phase 12, P12.9), so a dead main computer drops out of app lists quickly.
 */

/** How long caches keep our PTR and TXT records unless the service says otherwise. */
export const LONG_TTL = 4500;

/**
 * The backup computer's name (phase 12, P12.9): the shared name with `-standby`, cut so the
 * label stays within DNS's 63 characters.
 * @param {string} name The configured name, without `.local`.
 */
export function standbyMdnsName(name) {
  return `${name.slice(0, 63 - '-standby'.length).replace(/-+$/, '')}-standby`;
}

/**
 * The service instance's own label for this computer. A DNS label can't hold dots and is at
 * most 63 bytes, so only the first part of the host name is used.
 * @param {string} hostname
 */
export function serviceInstanceName(hostname) {
  const short = hostname
    .split('.')[0]
    .replace(/[^\w -]/g, '')
    .trim();
  return `AXtime RM${short ? ` on ${short}` : ''}`.slice(0, 63);
}

/**
 * The answer to one mDNS query, or null when it isn't about us: an A record for `axtime.local`,
 * and with `service` the DNS-SD records (PTR, SRV, TXT) that let the AXti.me app find RM
 * without anyone typing an address.
 * @param {{ questions?: MdnsQuestion[] }} query
 * @param {{
 *   host: string,
 *   addresses: { address: string, netmask: string }[],
 *   remote: string,
 *   service?: MdnsService,
 * }} context `host` is the full name (`axtime.local`), `remote` the asking device's address.
 */
export function mdnsAnswer(query, { host, addresses, remote, service }) {
  if (addresses.length === 0) return null;
  const wanted = host.toLowerCase();
  const ips = addressesFacing(remote, addresses);
  const full = service ? `${service.instance}.${SERVICE_TYPE}` : '';
  /** @type {object[]} */
  const answers = [];
  /** @type {object[]} */
  const additionals = [];
  const aRecords = () =>
    ips.map((ip) => ({
      name: host,
      type: 'A',
      class: 'IN',
      ttl: 120,
      // This name is ours alone: tell caches to drop older answers for it.
      flush: true,
      data: ip,
    }));
  const srv = () =>
    service && {
      name: full,
      type: 'SRV',
      class: 'IN',
      ttl: 120,
      flush: true,
      data: { priority: 0, weight: 0, port: service.port, target: host },
    };
  const txt = () =>
    service && {
      name: full,
      type: 'TXT',
      class: 'IN',
      ttl: service.ttl ?? LONG_TTL,
      flush: true,
      data: service.txt,
    };
  for (const q of query.questions ?? []) {
    const name = q.name.toLowerCase();
    const any = q.type === 'ANY';
    if (name === wanted && (q.type === 'A' || any)) answers.push(...aRecords());
    if (!service) continue;
    if (name === SERVICE_TYPE && (q.type === 'PTR' || any)) {
      answers.push({
        name: SERVICE_TYPE,
        type: 'PTR',
        class: 'IN',
        ttl: service.ttl ?? LONG_TTL,
        data: full,
      });
      additionals.push(srv(), txt(), ...aRecords());
    } else if (name === ALL_SERVICES && (q.type === 'PTR' || any)) {
      answers.push({ name: ALL_SERVICES, type: 'PTR', class: 'IN', ttl: 4500, data: SERVICE_TYPE });
    } else if (name === full.toLowerCase()) {
      if (q.type === 'SRV' || any) answers.push(srv());
      if (q.type === 'TXT' || any) answers.push(txt());
      if (answers.length > 0) additionals.push(...aRecords());
    }
  }
  if (answers.length === 0) return null;
  // Each record once, answers first: a query can ask for the same thing twice.
  const seen = new Set();
  const once = (/** @type {object[]} */ list) =>
    list.filter((r) => {
      const key = JSON.stringify(r);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const unique = once(answers);
  const extra = once(additionals);
  return extra.length > 0 ? { answers: unique, additionals: extra } : { answers: unique };
}

/**
 * An unsolicited announcement of our service from one address, so an app that is already
 * browsing sees RM as soon as it starts; with `goodbye`, the same records with TTL 0, which tell
 * browsers to drop RM straight away when it stops (RFC 6762 §8.3 and §10.1).
 * @param {{ host: string, ip: string, service: MdnsService, goodbye?: boolean }} options
 * @returns {{ answers: object[] }}
 */
export function serviceAnnouncement({ host, ip, service, goodbye = false }) {
  const full = `${service.instance}.${SERVICE_TYPE}`;
  /** @param {number} ttl */
  const life = (ttl) => (goodbye ? 0 : ttl);
  return {
    answers: [
      {
        name: SERVICE_TYPE,
        type: 'PTR',
        class: 'IN',
        ttl: life(service.ttl ?? LONG_TTL),
        data: full,
      },
      {
        name: full,
        type: 'SRV',
        class: 'IN',
        ttl: life(120),
        flush: true,
        data: { priority: 0, weight: 0, port: service.port, target: host },
      },
      {
        name: full,
        type: 'TXT',
        class: 'IN',
        ttl: life(service.ttl ?? LONG_TTL),
        flush: true,
        data: service.txt,
      },
      { name: host, type: 'A', class: 'IN', ttl: life(120), flush: true, data: ip },
    ],
  };
}

/**
 * @typedef {object} MdnsResponder
 * @property {() => boolean} active Whether at least one network is being answered on right now.
 * @property {() => string} host The name answered now (`axtime.local`).
 * @property {(next: { name?: string, service?: MdnsService }) => void} update Answers for another
 *   name or with other service records from now on (phase 12, P12.9: only the main computer
 *   answers `axtime.local`, and the role is in the TXT record), and announces them at once with
 *   the cache-flush bit, so phones drop the old address and role in seconds. The old name gets
 *   a goodbye.
 * @property {() => void} stop
 */

/**
 * Starts answering for `<name>.local`: one responder per network address, so an answer leaves
 * through the network the asking phone is on (a single socket sends every multicast reply
 * through one interface, so a Wi-Fi phone could get its answer on Ethernet). Each responder
 * answers only the queries its own address faces; the list of addresses is checked again every
 * `rescanMs`, so joining the event Wi-Fi after starting works too.
 * @param {object} options
 * @param {string} options.name
 * @param {import('./log.js').Logger} options.log
 * @param {() => ReturnType<typeof networkInterfaces>} [options.interfaces]
 * @param {MdnsService} [options.service] Also advertise the AXti.me app's Bonjour service.
 * @param {(address: string) => Promise<import('multicast-dns').MulticastDNS>} [options.create]
 *   Opens a responder on one address; tests replace it.
 * @param {number} [options.rescanMs]
 * @returns {Promise<MdnsResponder>}
 */
export async function startMdns({
  name,
  log,
  service: firstService,
  interfaces = networkInterfaces,
  create = open,
  rescanMs = 30_000,
}) {
  let host = `${name}.local`;
  /** @type {Map<string, import('multicast-dns').MulticastDNS>} */
  const responders = new Map();
  let stopped = false;
  let warned = false;
  let service = firstService;

  /**
   * Sends our service records from one responder; a socket that has already failed just skips it.
   * @param {string} ip @param {import('multicast-dns').MulticastDNS} mdns @param {boolean} goodbye
   */
  function announce(ip, mdns, goodbye) {
    if (!service) return;
    try {
      // Plain records; multicast-dns's types want dns-packet's narrower ones.
      mdns.respond(/** @type {any} */ (serviceAnnouncement({ host, ip, service, goodbye })));
    } catch (err) {
      log.debug(`Could not announce ${SERVICE_TYPE} on ${ip}`, { err });
    }
  }

  /**
   * @param {string} ip @param {import('multicast-dns').MulticastDNS} mdns
   * @param {{ goodbye?: boolean }} [options] Say goodbye first, while the socket still works.
   */
  function drop(ip, mdns, { goodbye = false } = {}) {
    if (responders.get(ip) === mdns) responders.delete(ip);
    if (goodbye) announce(ip, mdns, true);
    mdns.destroy();
  }

  async function sync() {
    const wanted = new Set(lanAddresses(interfaces()).map((a) => a.address));
    for (const [ip, mdns] of responders) if (!wanted.has(ip)) drop(ip, mdns, { goodbye: true });
    for (const ip of wanted) {
      if (responders.has(ip) || stopped) continue;
      let mdns;
      try {
        mdns = await create(ip);
      } catch (err) {
        if (!warned)
          log.warn(`Can't answer for ${host} on ${ip}; use the IP address instead`, { err });
        warned = true;
        continue;
      }
      if (stopped) {
        mdns.destroy();
        return;
      }
      responders.set(ip, mdns);
      announce(ip, mdns, false);
      mdns.on('error', (err) => {
        log.warn(`${host} stopped answering on ${ip}; use the IP address instead`, { err });
        drop(ip, mdns);
      });
      mdns.on('query', (query, rinfo) => {
        const addresses = lanAddresses(interfaces());
        const response = mdnsAnswer(query, { host, addresses, remote: rinfo.address, service });
        // Only the responder on the address facing the asker replies, out of its own network.
        if (!response || addressesFacing(rinfo.address, addresses)[0] !== ip) return;
        // A query from port 5353 gets the usual multicast answer; any other port is a plain DNS
        // client (dig, nslookup) asking directly, which expects a direct reply with its id.
        if (rinfo.port === 5353) mdns.respond(response);
        else mdns.respond({ ...response, id: query.id, questions: query.questions }, rinfo);
      });
    }
  }

  let syncing = sync();
  await syncing;
  const timer = setInterval(() => {
    syncing = syncing.then(sync, sync);
  }, rescanMs);
  timer.unref();
  if (responders.size > 0) log.info(`Answering for ${host} on the local network`);
  return {
    active: () => !stopped && responders.size > 0,
    host: () => host,
    update: (next) => {
      const nextHost = next.name ? `${next.name}.local` : host;
      if (nextHost !== host) {
        // The name we gave up: our goodbye for it, so caches drop this computer's address
        // (the other computer announces it for itself).
        for (const [ip, mdns] of responders) {
          try {
            mdns.respond(
              /** @type {any} */ ({
                // No cache-flush bit: that would also drop the address the other computer
                // announced for the name (RFC 6762 §10.2); TTL 0 removes only ours.
                answers: [{ name: host, type: 'A', class: 'IN', ttl: 0, data: ip }],
              }),
            );
          } catch (err) {
            log.debug(`Could not say goodbye for ${host} on ${ip}`, { err });
          }
        }
        log.info(`Answering for ${nextHost} on the local network instead of ${host}`);
        host = nextHost;
      }
      if (next.service) service = next.service;
      for (const [ip, mdns] of responders) announce(ip, mdns, false);
    },
    stop: () => {
      stopped = true;
      clearInterval(timer);
      for (const [ip, mdns] of responders) drop(ip, mdns, { goodbye: true });
    },
  };
}

/**
 * Opens a responder on one address once its socket is ready. Loaded on start only, so a problem
 * with the library can't stop the server from booting.
 * @param {string} address
 * @returns {Promise<import('multicast-dns').MulticastDNS>}
 */
async function open(address) {
  const { default: multicastDns } = await import('multicast-dns');
  // Bound to every address: a socket bound to one unicast address hears no multicast on
  // Linux. `interface` picks the network it joins and sends through.
  const mdns = multicastDns({ interface: address, bind: '0.0.0.0' });
  return new Promise((resolve, reject) => {
    mdns.once('ready', () => resolve(mdns));
    mdns.once('error', (err) => {
      mdns.destroy();
      reject(err);
    });
  });
}

/**
 * One AXti.me computer found by browsing `_axtime._tcp` (a backup computer looking for its main
 * computer, phase 12 P12.6).
 * @typedef {object} FoundService
 * @property {string} instance
 * @property {string} address IPv4 address.
 * @property {number} port
 * @property {Record<string, string>} txt
 */

/**
 * One mDNS answer as it arrived: its records (answers and additionals together) and the address
 * it came from.
 * @typedef {object} BrowsePacket
 * @property {{ type: string, name: string, data: any }[]} records
 * @property {string} [from]
 */

/**
 * Picks the AXti.me computers out of mDNS answers: a service's SRV gives host and port, its TXT
 * the key=value strings, and the host's A record the address. Each answer is read on its own:
 * every AXti.me computer that isn't a backup computer calls itself `axtime.local`, and two Pis
 * can have the same host name, so records from different computers must never be mixed. An
 * answer with no A record for its SRV's host uses the address it came from. Pure, for tests.
 * @param {BrowsePacket[]} packets
 * @returns {FoundService[]}
 */
export function servicesIn(packets) {
  const suffix = `.${SERVICE_TYPE}`.toLowerCase();
  /** @type {Map<string, FoundService>} */
  const found = new Map();
  for (const { records, from } of packets) {
    /** @type {Map<string, string>} */
    const addressOf = new Map();
    for (const r of records) {
      if (r.type === 'A' && typeof r.data === 'string') addressOf.set(r.name.toLowerCase(), r.data);
    }
    for (const r of records) {
      if (r.type !== 'SRV' || !r.name.toLowerCase().endsWith(suffix)) continue;
      const target = String(r.data?.target ?? '').toLowerCase();
      const address =
        addressOf.get(target) ?? (from && /^\d+\.\d+\.\d+\.\d+$/.test(from) ? from : '');
      if (!address || !Number.isInteger(r.data?.port)) continue;
      const instance = r.name.slice(0, r.name.length - suffix.length);
      /** @type {Record<string, string>} */
      const txt = {};
      for (const t of records) {
        if (t.type !== 'TXT' || t.name.toLowerCase() !== r.name.toLowerCase()) continue;
        for (const part of [t.data].flat()) {
          const text = Buffer.isBuffer(part) ? part.toString('utf8') : String(part);
          const eq = text.indexOf('=');
          if (eq > 0) txt[text.slice(0, eq)] = text.slice(eq + 1);
        }
      }
      found.set(`${address}:${r.data.port}`, { instance, address, port: r.data.port, txt });
    }
  }
  return [...found.values()];
}

/**
 * Asks the network which AXti.me computers are there and gathers answers for `timeoutMs`. The
 * question goes out through every network this computer is on, not just the one with the
 * default route: a Pi with Ethernet to the home router and Wi-Fi to the event router (or a
 * field network with no gateway at all, where a plain query has nowhere to go) still finds the
 * main computer. Nothing found (or multicast blocked) is an empty list, never an error: the
 * screen then offers to type an address.
 * @param {object} [options]
 * @param {number} [options.timeoutMs]
 * @param {import('./log.js').Logger} [options.log]
 * @param {() => ReturnType<typeof networkInterfaces>} [options.interfaces]
 * @param {(address: string) => Promise<import('multicast-dns').MulticastDNS>} [options.create]
 *   Opens a socket on one address; tests replace it.
 * @returns {Promise<FoundService[]>}
 */
export async function browseServices({
  timeoutMs = 2000,
  log,
  interfaces = networkInterfaces,
  create = open,
} = {}) {
  const addresses = lanAddresses(interfaces()).map((a) => a.address);
  /** @type {BrowsePacket[]} */
  const packets = [];
  const sockets = (
    await Promise.all(
      addresses.map(async (address) => {
        try {
          return await create(address);
        } catch (err) {
          log?.debug(`mDNS browse could not start on ${address}`, { err });
          return null;
        }
      }),
    )
  ).filter((s) => s !== null);
  if (sockets.length === 0) return [];
  for (const mdns of sockets) {
    mdns.on('response', (/** @type {any} */ packet, /** @type {any} */ rinfo) => {
      packets.push({
        records: [...(packet.answers ?? []), ...(packet.additionals ?? [])],
        from: rinfo?.address,
      });
    });
    mdns.on('error', () => {});
    try {
      mdns.query({ questions: [{ name: SERVICE_TYPE, type: 'PTR' }] });
    } catch {
      // Nothing to send through on this network.
    }
  }
  return new Promise((resolve) => {
    setTimeout(() => {
      for (const mdns of sockets) mdns.destroy();
      resolve(servicesIn(packets));
    }, timeoutMs).unref();
  });
}
