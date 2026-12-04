// Which URLs may be fetched: https on public addresses only. One private address refuses the whole host.
import { AppError } from '../lib/errors.js';
import { promises as dns } from 'node:dns';
import { BlockList, isIP } from 'node:net';

export class FetchError extends AppError {
  /** code: url_refused, unsupported_type, too_large, fetch_failed or fetch_timeout */
  constructor(message, code, status = 400) { super(message, { code, status }); }
}

const refuse = (why) => new FetchError(`URL refused: ${why}`, 'url_refused', 400);

// Everything that isn't a public address. IPv4 and IPv6 need separate lists: in one list, the rule for IPv4 written as IPv6
// would refuse every IPv4 address.
const BLOCKED_V4 = new BlockList();
const BLOCKED_V6 = new BlockList();
for (const [net, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) BLOCKED_V4.addSubnet(net, prefix, 'ipv4');
// IPv6 ranges that aren't public or that wrap an IPv4 address.
for (const [net, prefix] of [['::', 96], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64],
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) BLOCKED_V6.addSubnet(net, prefix, 'ipv6');

/** True when the IP address is not a public unicast address (or not an IP address at all). */
export function isBlockedAddress(address) {
  const family = isIP(address);
  if (!family) return true;
  return family === 4 ? BLOCKED_V4.check(address, 'ipv4') : BLOCKED_V6.check(address, 'ipv6');
}

const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.intranet', '.lan', '.home', '.corp', '.home.arpa'];

/** Static checks (no DNS): → the parsed URL. Also used on every redirect target. */
export function checkUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) throw refuse('empty');
  if (raw.length > 2048) throw refuse('longer than 2,048 characters');
  let url;
  try { url = new URL(raw.trim()); } catch { throw refuse('not a valid URL'); }
  if (url.protocol !== 'https:') throw refuse('only https:// URLs are fetched');
  if (url.username || url.password) throw refuse('URLs with a user name or password are not fetched');
  if (url.port && url.port !== '443') throw refuse('only the standard https port (443) is allowed');
  const host = hostOf(url);
  if (isIP(host)) {
    if (isBlockedAddress(host)) throw refuse(`${host} is not a public address`);
    return url;
  }
  if (host === 'localhost' || LOCAL_SUFFIXES.some((s) => host.endsWith(s))) throw refuse(`${host} is a local name`);
  if (!host.includes('.')) throw refuse(`${host} is not a public host name`);
  return url;
}

/** The URL's host without IPv6 brackets or a trailing dot, lower case. */
export const hostOf = (url) => url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();

/** Every address the host resolves to, all checked. These are the only ones the fetcher may connect to. */
export async function resolvePublic(url, lookup = dns.lookup) {
  const host = hostOf(url);
  const family = isIP(host);
  if (family) return [{ address: host, family }];
  let addresses;
  try {
    addresses = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new FetchError(`could not resolve ${host}`, 'fetch_failed', 502);
  }
  if (!Array.isArray(addresses) || !addresses.length) throw new FetchError(`could not resolve ${host}`, 'fetch_failed', 502);
  const bad = addresses.find((a) => isBlockedAddress(a.address));
  if (bad) throw refuse(`${host} resolves to ${bad.address}, which is not a public address`);
  return addresses.map((a) => ({ address: a.address, family: a.family ?? isIP(a.address) }));
}
