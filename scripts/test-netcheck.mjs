// Run: node scripts/test-netcheck.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { findings, stepsOf, clockOff, lagHint } from "../src/lib/netcheck.ts";
import { uk } from "../src/i18n/check.ts";

const p = (got, ms, ip = "1.1.1.1") => ({ ip, sent: 20, got, ms: got ? ms : null });
const well = () => ({
  link: { kind: "link", iface: "Wi-Fi", dev: "en0", media: "Wireless IEEE 802.11", ip: "192.168.1.5", gateway: "192.168.1.1" },
  router: { kind: "router", probe: p(20, 3, "192.168.1.1") },
  internet: { kind: "internet", probes: [p(20, 12), p(20, 14, "8.8.8.8")], tcp: true },
  dns: { kind: "dns", ok: true, ms: 24 },
  web: { kind: "web", open: true, secure: true, date: null },
  ipv6: { kind: "ipv6", have: true, works: true },
  rssi: -55,
  clock: 0,
});
const cut = { internet: { kind: "internet", probes: [p(0), p(0)], tcp: false }, dns: { kind: "dns", ok: false, ms: 0, direct: false }, web: { kind: "web", open: null, secure: false }, ipv6: { kind: "ipv6", have: true, works: false } };
const first = (change) => findings({ ...well(), ...change })[0]?.text ?? "";
const step = (change, id) => stepsOf({ ...well(), ...change }).find((s) => s.id === id);

assert.deepEqual(findings(well()), []);
assert.ok(stepsOf(well()).every((s) => s.tone === "good"));
assert.equal(stepsOf(well()).length, 7);
assert.match(first({ ...cut, link: { kind: "link", iface: null, dev: "", media: "" }, router: { kind: "router", probe: null } }), /not connected/);
assert.match(first({ ...cut, link: { ...well().link, ip: "169.254.7.7", gateway: null }, router: { kind: "router", probe: null } }), /did not give/);
assert.match(first(cut), /router works, but there is no internet/);
assert.match(first({ ...cut, router: { kind: "router", probe: p(0) } }), /router does not answer/);
assert.match(first({ ...cut, router: { kind: "router", probe: null }, link: { ...well().link, dev: "utun4", gateway: null } }), /VPN/);
assert.match(first({ ...cut, router: { kind: "router", probe: null }, link: { ...well().link, dev: "pdp_ip0", gateway: null } }), /mobile data/);
// One finding is enough when nothing works: no clock, IPv6 or signal on top.
assert.equal(findings({ ...well(), ...cut, rssi: -88, clock: 90 }).length, 1);
// A silent router is a fault only without internet.
assert.equal(first({ router: { kind: "router", probe: p(0) } }), "");
assert.equal(step({ router: { kind: "router", probe: p(0) } }, "router").tone, "off");
assert.equal(step({ ...cut, router: { kind: "router", probe: p(0) } }, "router").tone, "bad");
// Hotel: everything answers but not with what was asked; or pings do not pass.
const hotel = { web: { kind: "web", open: false, secure: false } };
assert.equal(findings({ ...well(), ...hotel })[0].signIn, true);
assert.equal(findings({ ...well(), ...cut, ...hotel })[0].signIn, true);
// Ping and one test page are blocked at work, pages open.
const work = { internet: { kind: "internet", probes: [p(0), p(0)], tcp: true }, web: { kind: "web", open: false, secure: true } };
assert.equal(first(work), "");
assert.equal(step(work, "internet").say[0].text, "works, ping is blocked");
const dns = (direct) => findings({ ...well(), dns: { kind: "dns", ok: false, ms: 0, direct }, web: { kind: "web", open: null, secure: false } });
assert.equal(dns(true).length, 1);
assert.match(dns(true)[0].advice.text, /1\.1\.1\.1/);
assert.doesNotMatch(dns(false)[0].advice.text, /1\.1\.1\.1/);
// Where the data gets lost.
const lossy = { internet: { kind: "internet", probes: [p(15, 20), p(16, 20)], tcp: true } };
assert.match(first(lossy), /gets lost/);
assert.equal(findings({ ...well(), ...lossy })[0].vars.n, 20);
assert.match(first({ ...lossy, router: { kind: "router", probe: p(16, 9) } }), /between this device and the router/);
// A network that lets only a few pings through: pages and names come at once, so nothing is lost.
const few = { internet: { kind: "internet", probes: [p(1, 10), p(0)], tcp: true } };
assert.equal(first(few), "");
assert.equal(step(few, "internet").tone, "good");
assert.match(first({ ...few, web: { kind: "web", open: true, secure: false } }), /secure pages/);
assert.match(first({ ...few, dns: { kind: "dns", ok: true, ms: 2600 } }), /gets lost/);
// A router that answers only some pings, while everything arrives behind it, is fine; so is one lost ping, and one busy server.
assert.equal(first({ router: { kind: "router", probe: p(10, 3) } }), "");
assert.equal(first({ internet: { kind: "internet", probes: [p(19, 12), p(4, 300)], tcp: true } }), "");
assert.match(first({ internet: { kind: "internet", probes: [p(20, 640), p(20, 650)], tcp: true } }), /slowly: \{n\} ms/);
assert.match(first({ rssi: -80 }), /signal is weak/);
assert.match(first({ clock: -600 }), /clock/);
assert.match(first({ ipv6: { kind: "ipv6", have: true, works: false } }), /IPv6/);
assert.equal(first({ ipv6: { kind: "ipv6", have: false, works: false } }), "");
assert.match(first({ web: { kind: "web", open: true, secure: false, error: "x" } }), /secure pages/);
// Half-way through the check.
assert.deepEqual(stepsOf({}), []);
assert.equal(stepsOf({ link: well().link }).length, 1);

assert.equal(clockOff("Sun, 27 Dec 2026 12:00:00 GMT", Date.UTC(2026, 11, 27, 12, 10)), 10);
assert.equal(clockOff(null, 0), null);
assert.equal(lagHint(20, null, null), null);
assert.equal(lagHint(20, 45, 60).tone, "good");
assert.equal(lagHint(20, 45, 140).tone, "warn");
assert.match(lagHint(20, 45, 900).text, /being sent/);
assert.match(lagHint(20, 900, 45).text, /is downloading/);

// Every sentence of the check is in the dictionaries.
const src = readFileSync(new URL("../src/lib/netcheck.ts", import.meta.url), "utf8");
for (const [, s] of src.matchAll(/"((?:[^"\\]|\\.)*)"/g)) if (/^[A-Z].* .*[.:]$/.test(s)) assert.ok(s in uk, `not translated: ${s}`);
console.log("netcheck ok");
