// Run: node scripts/test-netmap.mjs
import assert from "node:assert/strict";
import { compare, findMap, fits, fromFile, layout, nodeSize, remember, toFile } from "../src/lib/netmap.ts";
import { mapInPage, toPage } from "../src/lib/mappage.ts";

const host = (n, mac, extra = {}) => ({ ip: `192.168.1.${n}`, mac, services: [], randomMac: false, isSelf: false, isGateway: false, firstSeenMs: 1, isNew: false, ...extra });
const M = (n) => `00:00:00:00:00:${String(n).padStart(2, "0")}`;
const run = (map, hosts, o = {}) => compare(map, hosts, { finished: true, names: true, network: "192.168.1.0/24", now: 5, ...o });
const os = (name, sure) => ({ logo: "linux", name, sure, why: "" });

const first = run(null, [host(1, M(1), { isGateway: true }), host(2, M(2), { os: os("Ubuntu", true) }), host(3, M(3)), host(4, null)]);
assert.equal(first.map.devices.length, 4);
assert.ok(Object.values(first.live).every((l) => l.on && !l.fresh), "the first scan has no 'new' devices");
first.map.devices[1].label = "Server";

// 2 got address 9, 3 is silent, 5 is new, 4 showed its MAC.
const next = run(first.map, [host(1, M(1), { isGateway: true }), host(9, M(2), { os: os("Linux", false) }), host(5, M(5)), host(4, M(4))]);
const by = (c, ip) => c.map.devices.find((d) => d.ip === ip);
assert.equal(by(next, "192.168.1.9").label, "Server");
assert.equal(by(next, "192.168.1.9").os.name, "Ubuntu", "a guess does not replace what the device said");
assert.equal(next.live["192.168.1.2"].wasIp, "192.168.1.2");
assert.equal(next.live["192.168.1.3"].on, false);
assert.equal(next.live["192.168.1.5"].fresh, true);
assert.equal(by(next, "192.168.1.4").mac, M(4));
assert.equal(next.map.devices.length, 5);
assert.equal(run(first.map, [], { finished: false }).live["192.168.1.3"].on, null, "a stopped scan proves nothing");

// Two devices swapped addresses: each keeps its name.
const swap = run(first.map, [host(3, M(2)), host(2, M(3))]);
assert.equal(by(swap, "192.168.1.3").label, "Server");
assert.equal(swap.map.devices.length, 4);
// Another device on a known address does not inherit its name.
const other = run(first.map, [host(2, M(8))]);
assert.equal(other.map.devices.length, 5);
assert.equal(other.map.devices.find((d) => d.mac === M(8)).label, undefined);
assert.equal(new Set(other.map.devices.map((d) => d.id)).size, 5);
// The same addresses at home and in the office.
const foreign = run(first.map, [host(1, M(7), { isGateway: true }), host(2, M(6))]);
assert.ok(foreign.foreign && foreign.map === first.map);

// Every network has its own map; the router tells apart networks with the same addresses.
const office = run(null, [host(1, M(7), { isGateway: true })]).map;
const cafe = { network: "10.0.0.0/24", devices: [] };
let maps = [first.map, office, cafe].reduce(remember, []);
assert.deepEqual(maps, [cafe, office, first.map]);
assert.equal(findMap(maps, "192.168.1.0/24", M(1)), first.map);
assert.equal(findMap(maps, "192.168.1.0/24", M(7).toUpperCase()), office);
assert.equal(findMap(maps, "192.168.1.0/24", M(9)), null);
assert.equal(findMap(maps, "172.16.0.0/24"), null);
assert.ok(fits(cafe, "10.0.0.0/24", M(1)) && !fits(null, "10.0.0.0/24"));
maps = remember(maps, next.map);
assert.deepEqual(maps, [next.map, cafe, office], "a newer map replaces the older one of the same network only");
for (let i = 0; i < 30; i++) maps = remember(maps, { network: `10.1.${i}.0/24`, devices: [] });
assert.equal(maps.length, 12);

// File.
const back = fromFile(toFile(first.map, new Date(0)));
assert.deepEqual(JSON.parse(JSON.stringify(back)), JSON.parse(JSON.stringify(first.map)));
for (const bad of ["", "null", "[]", "{}", '{"type":"network-map","version":1,"network":"x","devices":[]}']) assert.equal(fromFile(bad), null);
const odd = fromFile(JSON.stringify({ type: "network-map", version: 1, network: "10.0.0.0/24", devices: [null, 5, { ip: "10.0.0.999" }, { ip: "evil.com" }, { ip: "10.0.0.1", label: 7, os: "x", mac: "zz" }, { ip: "10.0.0.1" }] }));
assert.deepEqual(odd.devices.map((d) => [d.id, d.label, d.os, d.mac]), [["10.0.0.1", undefined, undefined, undefined], ["10.0.0.1#2", undefined, undefined, undefined]]);

// Web page: opens again as a map, and a device's name cannot become markup.
const evil = '</script><img src=x onerror=alert(1)>"\'&';
first.map.devices[2].label = evil;
const page = toPage("<svg></svg>", [{ id: "a", ip: "192.168.1.3", name: evil, rows: [["Name", evil]] }], toFile(first.map, new Date(0)), { title: evil, asOf: "", hint: "", close: "" });
assert.ok(!page.includes("<img"));
assert.equal(page.match(/<\/script>/g).length, 3);
assert.equal(fromFile(mapInPage(page)).devices[2].label, evil);
assert.equal(mapInPage("<html></html>"), null);

// Layout: nothing overlaps and everything is inside, from a phone to a wide screen.
for (const w of [330, 375, 700, 1000, 1600])
  for (const n of [0, 1, 2, 5, 9, 24, 25, 40, 80, 254, 1000]) {
    const l = layout(n, w);
    const NODE = nodeSize(w);
    assert.equal(l.spots.length, n);
    const all = [l.center, l.internet, ...l.spots];
    all.forEach((p, i) => {
      assert.ok(p.x >= NODE.w / 2 - 1 && p.x <= l.width - NODE.w / 2 + 1 && p.y >= NODE.h / 2 - 1 && p.y <= l.height - NODE.h / 2 + 1, `outside: ${n} at ${w}`);
      for (const q of all.slice(i + 1)) assert.ok(Math.abs(p.x - q.x) >= NODE.w - 0.01 || Math.abs(p.y - q.y) >= NODE.h - 0.01, `overlap: ${n} devices, width ${w}`);
    });
    if (n === 40 || n === 9 || n === 254) console.log(`${n} devices, width ${w}: ${Math.round(l.width)}x${l.height}`);
  }
console.log("netmap: ok");
