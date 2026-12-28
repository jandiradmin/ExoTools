// Run: node scripts/test-netflow.mjs
import assert from "node:assert/strict";
import { addFlow, byCountry, flowOf, ipOf, learn, LEARN_MS, spots, top } from "../src/lib/netflow.ts";

const geo = (countryCode, asn, org, lat = 1, lon = 2, more = {}) => ({ status: "success", countryCode, asn, org, isp: "", lat, lon, ...more });
const conn = (remote, dRx, dTx, cls = "inet") => ({ remote, dRx, dTx, class: cls });

assert.equal(ipOf("1.2.3.4:443"), "1.2.3.4");
assert.equal(ipOf("[2001:db8::1]:443"), "2001:db8::1");
assert.equal(ipOf("*:5353"), null);

const f = flowOf([conn("192.0.2.1:443", 10, 1), conn("192.0.2.1:80", 5, 1), conn("192.168.1.1:53", 9, 9, "lan"), conn("192.0.2.9:443", 0, 0)]);
assert.deepEqual(f, { "192.0.2.1": [15, 2], "192.0.2.9": [0, 0] });
const sum = {};
addFlow(sum, f);
addFlow(sum, f);
assert.deepEqual(sum, { "192.0.2.1": [30, 4] }, "idle connections carry no traffic");

const places = { a: geo("DE", "AS1 One", "One"), b: geo("DE", "AS2 Two", "Two"), c: geo("US", "AS3 Three", "Three", 5, 6), p: { status: "success", special: "Private network", countryCode: "" } };
const flows = { x: { a: [10, 0], b: [1, 0] }, y: { a: [50, 0], c: [5, 0], z: [1, 0] } };
const lands = byCountry(flows, places);
assert.deepEqual(lands.map((s) => [s.code, s.rx, s.ips, s.apps.join()]), [["DE", 61, 2, "y,x"], ["US", 5, 1, "y"], ["", 1, 1, "y"]]);
assert.deepEqual(spots(flows, places).map((s) => [s.ips, s.owners.join()]), [[2, "One,Two"], [1, "Three"]]);

const h = { ms: 0, countries: [], owners: [] };
assert.equal(learn(h, places.a), null, "learning is silent");
h.ms = LEARN_MS;
assert.equal(learn(h, places.a), null, "known place");
assert.equal(learn(h, undefined), null);
assert.equal(learn(h, places.p), null);
assert.deepEqual(learn(h, places.b), { country: undefined, owner: "Two" });
assert.deepEqual(learn(h, places.c), { country: "US", owner: "Three" });
assert.equal(learn(h, places.c), null, "told once");

assert.deepEqual(top([["a", 1], ["b", 5], ["c", 0], ["d", 3]], (v) => v, 2), [["b", 5], ["d", 3]]);
console.log("ok: netflow");
