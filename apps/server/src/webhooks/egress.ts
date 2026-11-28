import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { BlockList, isIP } from "node:net";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";

/** Loopback, private, link-local, carrier-grade NAT, multicast and reserved ranges: never reached unless allowed. */
const INTERNAL = new BlockList();
for (const [network, prefix] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const) INTERNAL.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["64:ff9b::", 96]] as const) INTERNAL.addSubnet(network, prefix, "ipv6");

export class EgressBlockedError extends Error {}

/**
 * Hosts and networks an admin has opened on purpose (an n8n on the office network, say): a host name, an address,
 * or a network in CIDR form such as 10.0.4.0/24.
 */
export class EgressAllowList {
  private readonly hosts = new Set<string>();
  private readonly networks = new BlockList();
  constructor(entries: string[]) {
    for (const raw of entries) {
      const entry = raw.trim().toLowerCase();
      if (!entry) continue;
      const [address, prefix] = entry.split("/");
      const family = isIP(address ?? "");
      if (family && prefix !== undefined) this.networks.addSubnet(address!, Number(prefix), family === 6 ? "ipv6" : "ipv4");
      else if (family) this.networks.addAddress(address!, family === 6 ? "ipv6" : "ipv4");
      else this.hosts.add(entry);
    }
  }
  allowsHost(host: string) { return this.hosts.has(host.toLowerCase()); }
  allowsAddress(address: string, family: number) { return this.networks.check(address, family === 6 ? "ipv6" : "ipv4"); }
}

/** Throws when an address is internal and not allowed. IPv4 written as IPv6 (::ffff:10.0.0.1) counts as IPv4. */
export function assertReachable(address: string, family: number, allow: EgressAllowList) {
  const mapped = family === 6 && /^::ffff:(\d+\.){3}\d+$/i.test(address) ? address.slice(7) : null;
  const [ip, kind] = mapped ? [mapped, 4] : [address, family];
  if (allow.allowsAddress(ip, kind)) return;
  if (INTERNAL.check(ip, kind === 6 ? "ipv6" : "ipv4")) throw new EgressBlockedError(`${ip} is an internal address: add it to the allowed networks to reach it`);
}

export interface PostResult { status: number; snippet: string; durationMs: number }

/**
 * POSTs a body without following redirects. The address is checked when the connection is made, after DNS, so a
 * name that resolves to an internal address is refused even if it changes between checks.
 */
export function postOnce(url: string, body: string, headers: Record<string, string>, allow: EgressAllowList, timeoutMs = 10_000): Promise<PostResult> {
  const target = new URL(url);
  if (target.protocol !== "https:" && target.protocol !== "http:") return Promise.reject(new EgressBlockedError("Only http and https URLs"));
  const host = target.hostname.replace(/^\[|\]$/g, "");
  const trusted = allow.allowsHost(host);
  if (!trusted && isIP(host)) {
    try { assertReachable(host, isIP(host), allow); } catch (e) { return Promise.reject(e); }
  }
  const lookup = (hostname: string, options: { all?: boolean }, done: (err: Error | null, address: string | LookupAddress[], family?: number) => void) => {
    dnsLookup(hostname, { all: true }, (err, addresses) => {
      if (err) return done(err, "");
      try { if (!trusted) for (const a of addresses) assertReachable(a.address, a.family, allow); }
      catch (e) { return done(e as Error, ""); }
      if (options.all) return done(null, addresses);
      done(null, addresses[0]!.address, addresses[0]!.family);
    });
  };
  const send = target.protocol === "https:" ? httpsRequest : httpRequest;
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const req = send(target, { method: "POST", headers: { ...headers, "content-length": Buffer.byteLength(body).toString() }, lookup: lookup as never, timeout: timeoutMs }, (res: IncomingMessage) => {
      let snippet = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => { if (snippet.length < 1000) snippet += chunk; else res.destroy(); });
      res.on("close", () => resolve({ status: res.statusCode ?? 0, snippet: snippet.slice(0, 1000), durationMs: Date.now() - started }));
    });
    req.on("timeout", () => req.destroy(new Error(`No answer within ${timeoutMs / 1000} s`)));
    req.on("error", reject);
    req.end(body);
  });
}
