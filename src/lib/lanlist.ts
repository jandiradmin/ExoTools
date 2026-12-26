/** LAN scan: order of the list, and names kept from earlier scans. */

export interface Listed {
  ip: string;
  mac?: string | null;
  vendor?: string | null;
  hostname?: string | null;
  friendly?: string | null;
  model?: string | null;
  rttMs?: number | null;
  isSelf: boolean;
  isNew: boolean;
  firstSeenMs: number;
  os?: { name: string } | null;
}
export type SortKey = "ip" | "seen" | "name" | "os" | "mac" | "vendor" | "ping";

export const ipNum = (ip: string) => ip.split(".").reduce((n, o) => n * 256 + Number(o), 0);

const value = (h: Listed, key: SortKey): string | number | null | undefined =>
  key === "ip"
    ? ipNum(h.ip)
    : key === "seen"
      ? -h.firstSeenMs
      : key === "name"
        ? h.hostname || h.friendly || h.model
        : key === "os"
          ? h.os?.name
          : key === "mac"
            ? h.mac
            : key === "vendor"
              ? h.vendor
              : h.isSelf
                ? null
                : h.rttMs;

/** Without a key: new devices first, the latest on top, the rest by address. Devices without a value go last both ways. */
export function sortHosts<T extends Listed>(list: T[], key: SortKey | null, down = false): T[] {
  const byIp = (a: T, b: T) => ipNum(a.ip) - ipNum(b.ip);
  if (!key) return [...list].sort((a, b) => Number(b.isNew) - Number(a.isNew) || (a.isNew ? b.firstSeenMs - a.firstSeenMs : 0) || byIp(a, b));
  return [...list].sort((a, b) => {
    const [x, y] = [value(a, key), value(b, key)];
    const [noX, noY] = [x == null || x === "", y == null || y === ""];
    if (noX || noY) return Number(noX) - Number(noY) || byIp(a, b);
    const c = typeof x === "number" ? x - (y as number) : (x as string).localeCompare(y as string, undefined, { sensitivity: "base", numeric: true });
    return (down ? -c : c) || byIp(a, b);
  });
}

/** What a device called itself, by MAC address. */
export type Names = Record<string, { hostname?: string; friendly?: string; model?: string; at: number }>;
/** More than a scan can find (a /20), so that no device pushes out another of the same scan. */
const KEEP = 5000;
const DAY = 86_400_000;

/** Take in what the devices say now; the same object when there is nothing to save. */
export function learn(names: Names, hosts: Listed[], now: number): Names {
  let next = names;
  for (const h of hosts) {
    if (!h.mac || h.isSelf || !(h.hostname || h.friendly || h.model)) continue;
    const old = names[h.mac];
    const said = { hostname: h.hostname || old?.hostname, friendly: h.friendly || old?.friendly, model: h.model || old?.model };
    if (old && old.hostname === said.hostname && old.friendly === said.friendly && old.model === said.model && now - old.at < DAY) continue;
    if (next === names) next = { ...names };
    next[h.mac] = { ...said, at: now };
  }
  const all = Object.entries(next);
  return all.length > KEEP ? Object.fromEntries(all.sort((a, b) => b[1].at - a[1].at).slice(0, KEEP)) : next;
}

/** A device that does not say its name now gets the one it said before. */
export function recall<T extends Listed>(names: Names, h: T): T & { recalled?: boolean } {
  const old = h.mac && !h.hostname && !h.friendly ? names[h.mac] : undefined;
  if (!old || !(old.hostname || old.friendly)) return h;
  return { ...h, hostname: old.hostname, friendly: old.friendly, model: h.model || old.model, recalled: true };
}
