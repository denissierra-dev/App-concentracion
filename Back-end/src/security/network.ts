import fs from 'node:fs';
import type https from 'node:https';
import net from 'node:net';

const LOOPBACK_BLOCKLIST = new net.BlockList();
LOOPBACK_BLOCKLIST.addSubnet('127.0.0.0', 8, 'ipv4');
LOOPBACK_BLOCKLIST.addAddress('::1', 'ipv6');

const PRIVATE_NETWORK_BLOCKLIST = new net.BlockList();
PRIVATE_NETWORK_BLOCKLIST.addSubnet('10.0.0.0', 8, 'ipv4');
PRIVATE_NETWORK_BLOCKLIST.addSubnet('172.16.0.0', 12, 'ipv4');
PRIVATE_NETWORK_BLOCKLIST.addSubnet('192.168.0.0', 16, 'ipv4');
PRIVATE_NETWORK_BLOCKLIST.addSubnet('169.254.0.0', 16, 'ipv4');
PRIVATE_NETWORK_BLOCKLIST.addSubnet('fc00::', 7, 'ipv6');
PRIVATE_NETWORK_BLOCKLIST.addSubnet('fe80::', 10, 'ipv6');

/**
 * Normalizes a raw IP address or bracketed IPv6 literal by removing brackets and zone IDs.
 */
export function normalizeIp(rawIp: string | undefined): string {
  if (!rawIp) {
    return '';
  }

  let candidate = rawIp.trim();
  if (candidate.startsWith('[') && candidate.endsWith(']')) {
    candidate = candidate.slice(1, -1);
  }

  const zoneIndex = candidate.indexOf('%');
  if (zoneIndex !== -1) {
    candidate = candidate.slice(0, zoneIndex);
  }

  return candidate.toLowerCase();
}

function checkBlockList(blockList: net.BlockList, rawIp: string | undefined): boolean {
  const ip = normalizeIp(rawIp);
  const ipVersion = net.isIP(ip);
  if (ipVersion === 4) {
    return blockList.check(ip, 'ipv4');
  }
  if (ipVersion === 6) {
    return blockList.check(ip, 'ipv6');
  }
  return false;
}

/**
 * Returns true for loopback IPv4 (`127.0.0.0/8`), IPv6 (`::1`), and IPv4-mapped loopback (`::ffff:127.x.x.x`).
 */
export function isLoopbackIp(rawIp: string | undefined): boolean {
  return checkBlockList(LOOPBACK_BLOCKLIST, rawIp);
}

/**
 * Returns true for RFC1918, link-local, and IPv6 ULA/link-local private network addresses.
 */
export function isPrivateNetworkIp(rawIp: string | undefined): boolean {
  return checkBlockList(PRIVATE_NETWORK_BLOCKLIST, rawIp);
}

/**
 * Returns true if the client IP is authorized to use local plain HTTP according to policy.
 */
export function isLocalClientIp(
  rawIp: string | undefined,
  allowPrivateNetworkHttp = false
): boolean {
  if (isLoopbackIp(rawIp)) {
    return true;
  }
  return allowPrivateNetworkHttp && isPrivateNetworkIp(rawIp);
}

/**
 * Returns true for hostnames pointing strictly to the local machine (or private LAN when opted in).
 */
export function isLocalHostname(
  rawHostname: string | undefined,
  allowPrivateNetworkHttp = false
): boolean {
  if (!rawHostname) {
    return false;
  }

  let hostname = rawHostname.trim().toLowerCase();
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    hostname = hostname.slice(1, -1);
  }
  hostname = hostname.replace(/\.$/, '');

  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    return true;
  }

  return isLocalClientIp(hostname, allowPrivateNetworkHttp);
}

/**
 * Returns true when a server bind host targets only the local loopback interface.
 */
export function isLoopbackBindHost(rawHost: string | undefined): boolean {
  if (!rawHost) {
    return false;
  }
  const normalized = rawHost.trim().toLowerCase();
  return normalized === 'localhost' || isLoopbackIp(normalized);
}

export interface TlsFilesConfig {
  certPath?: string;
  keyPath?: string;
  caPath?: string;
  passphrase?: string;
}

function readRequiredPemFile(filePath: string, label: string): Buffer {
  const trimmed = filePath.trim();
  let stat: fs.Stats;
  try {
    stat = fs.statSync(trimmed);
  } catch (err) {
    throw new Error(
      `Failed to access TLS ${label} at "${trimmed}": ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (!stat.isFile()) {
    throw new Error(`TLS ${label} path "${trimmed}" must point to a regular file`);
  }

  const content = fs.readFileSync(trimmed);
  if (content.length === 0) {
    throw new Error(`TLS ${label} file "${trimmed}" is empty`);
  }
  return content;
}

/**
 * Loads PEM certificate/key files and enforces modern TLS 1.2+ server defaults.
 */
export function loadTlsServerOptions(config: TlsFilesConfig): https.ServerOptions {
  if (!config.certPath || !config.keyPath) {
    throw new Error('Both TLS_CERT_PATH and TLS_KEY_PATH are required when HTTPS_ENABLED=true');
  }

  const cert = readRequiredPemFile(config.certPath, 'certificate (TLS_CERT_PATH)');
  const key = readRequiredPemFile(config.keyPath, 'private key (TLS_KEY_PATH)');
  const ca = config.caPath ? readRequiredPemFile(config.caPath, 'CA bundle (TLS_CA_PATH)') : undefined;

  return {
    cert,
    key,
    ...(ca ? { ca } : {}),
    ...(config.passphrase ? { passphrase: config.passphrase } : {}),
    minVersion: 'TLSv1.2',
    honorCipherOrder: true,
  };
}
