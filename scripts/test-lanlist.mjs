// Run: node scripts/test-lanlist.mjs
import assert from "node:assert/strict";
import { learn, recall, sortHosts } from "../src/lib/lanlist.ts";

const h = (ip, more = {}) => ({ ip, isSelf: false, isNew: false, firstSeenMs: 1000, ...more });
const list = [
  h("10.0.0.10", { hostname: "beta", rttMs: 5, vendor: "Zyxel", mac: "02", os: { name: "iOS" } }),
  h("10.0.0.2", { rttMs: 20, isNew: true, firstSeenMs: 5000 }),
  h("10.0.0.1", { hostname: "Alpha", vendor: "apple", mac: "01", firstSeenMs: 900 }),
  h("10.0.0.3", { friendly: "tv10", isSelf: true, rttMs: 0, firstSeenMs: 950 }),
  h("10.0.0.4", { friendly: "tv9", rttMs: 100 }),
];
const ips = (...a) => sortHosts(...a).map((x) => x.ip.split(".")[3]).join();
assert.equal(ips(list, null), "2,1,3,4,10");
assert.equal(ips(list, "ip"), "1,2,3,4,10");
assert.equal(ips(list, "ip", true), "10,4,3,2,1");
// Case does not matter, numbers count as numbers, nameless last in both directions.
assert.equal(ips(list, "name"), "1,10,4,3,2");
assert.equal(ips(list, "name", true), "3,4,10,1,2");
assert.equal(ips(list, "ping"), "10,2,4,1,3");
assert.equal(ips(list, "ping", true), "4,2,10,1,3");
assert.equal(ips(list, "vendor"), "1,10,2,3,4");
assert.equal(ips(list, "mac", true), "10,1,2,3,4");
assert.equal(ips(list, "os"), "10,1,2,3,4");
assert.equal(ips(list, "seen"), "2,4,10,3,1");
assert.equal(list[0].ip, "10.0.0.10");

const none = {};
let names = learn(none, list, 1);
assert.deepEqual(Object.keys(names).sort(), ["01", "02"]);
assert.deepEqual(none, {});
assert.equal(learn(names, list, 2), names);
const mute = recall(names, h("10.0.0.77", { mac: "02" }));
assert.deepEqual([mute.hostname, mute.recalled], ["beta", true]);
// A name said now wins, and an unknown device stays without one.
assert.equal(recall(names, h("10.0.0.5", { mac: "02", hostname: "new" })).hostname, "new");
assert.equal(recall(names, h("10.0.0.5", { mac: "09" })).hostname, undefined);
assert.equal(recall(names, h("10.0.0.5")).recalled, undefined);
// What was once said is not forgotten by a shorter answer.
names = learn(names, [h("10.0.0.10", { mac: "02", friendly: "Beta TV" })], 3);
assert.deepEqual([names["02"].hostname, names["02"].friendly], ["beta", "Beta TV"]);
const many = learn({}, Array.from({ length: 5200 }, (_, i) => h("10.0.0.1", { mac: "m" + i, hostname: "n" })), 1);
assert.equal(Object.keys(many).length, 5000);
console.log("lanlist ok");
