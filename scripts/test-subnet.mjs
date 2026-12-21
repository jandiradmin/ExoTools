// Run: node scripts/test-subnet.mjs
import assert from "node:assert/strict";
import { parseInput, facts, fmt6, fmt6full, parse6, cidr, split, vlsm, join, rangeToNets, prefixForHosts, bits4, kindOf } from "../src/lib/subnet.ts";

const net = (s) => {
  const p = parseInput(s);
  assert.equal(p.kind, "net", s);
  return p;
};

// The example from the explanation.
let f = facts(net("192.168.4.77/26").net);
assert.deepEqual([f.network, f.mask, f.wildcard, f.broadcast, f.first, f.last, f.hosts, f.cls, f.kind], ["192.168.4.64/26", "255.255.255.192", "0.0.0.63", "192.168.4.127", "192.168.4.65", "192.168.4.126", 62n, "C", "Private"]);
assert.equal(f.reverse, "4.168.192.in-addr.arpa");
// Same network written as mask, slash-mask and wildcard.
for (const s of ["192.168.4.77 255.255.255.192", "192.168.4.77/255.255.255.192", "192.168.4.77 0.0.0.63", " 192.168.4.77  /  26 "]) assert.equal(cidr(net(s).net), "192.168.4.64/26", s);
// /31 and /32 have no network or broadcast address.
f = facts(net("10.0.0.1/31").net);
assert.deepEqual([f.first, f.last, f.hosts, f.broadcast], ["10.0.0.0", "10.0.0.1", 2n, undefined]);
f = facts(net("8.8.8.8/32").net);
assert.deepEqual([f.first, f.hosts, f.kind], ["8.8.8.8", 1n, "Public"]);
f = facts(net("0.0.0.0/0").net);
assert.equal(f.hosts, 4294967294n);
// Bare address takes its old class.
assert.equal(net("10.1.2.3").net.prefix, 8);
assert.equal(net("172.20.1.1").net.prefix, 16);
assert.equal(net("192.168.1.1").guessed, true);
assert.equal(kindOf(net("100.70.1.1/32").net), "Shared (CGNAT)");
assert.equal(kindOf(net("172.32.0.1/32").net), "Public");
// Errors.
for (const [s, e] of [["", "empty"], ["300.1.1.1/24", "address"], ["1.2.3.4/33", "prefix"], ["1.2.3.4 255.0.255.0", "mask"], ["hello", "address"]]) assert.equal(parseInput(s).error, e, s);

// IPv6.
assert.equal(fmt6(parse6("2001:0db8:0000:0000:0000:0000:0000:0001")), "2001:db8::1");
assert.equal(fmt6(parse6("2001:db8:0:1:0:0:0:1")), "2001:db8:0:1::1");
assert.equal(fmt6(parse6("::")), "::");
assert.equal(fmt6(parse6("::ffff:192.168.1.1")), "::ffff:c0a8:101");
assert.equal(fmt6full(parse6("fe80::1")), "fe80:0000:0000:0000:0000:0000:0000:0001");
assert.equal(parse6("1::2::3"), null);
f = facts(net("2001:db8:abcd:12::1/48").net);
assert.deepEqual([f.network, f.last, f.total, f.kind], ["2001:db8:abcd::/48", "2001:db8:abcd:ffff:ffff:ffff:ffff:ffff", 2n ** 80n, "Documentation"]);
assert.equal(f.reverse, "d.c.b.a.8.b.d.0.1.0.0.2.ip6.arpa");
assert.equal(net("fd00::5").net.prefix, 64);
assert.equal(kindOf(net("fd12::/64").net), "Unique local (private)");

// Range → networks.
let r = parseInput("10.0.0.5 - 10.0.0.20");
assert.equal(r.kind, "range");
assert.deepEqual(r.nets.map(cidr), ["10.0.0.5/32", "10.0.0.6/31", "10.0.0.8/29", "10.0.0.16/30", "10.0.0.20/32"]);
assert.deepEqual(rangeToNets(4, 0n, 2n ** 32n - 1n).map(cidr), ["0.0.0.0/0"]);
assert.deepEqual(parseInput("192.168.1.255 – 192.168.1.0").nets.map(cidr), ["192.168.1.0/24"]);

// Split.
const s = split(net("192.168.1.0/24").net, 26);
assert.equal(s.count, 4n);
assert.deepEqual(s.nets.map(cidr), ["192.168.1.0/26", "192.168.1.64/26", "192.168.1.128/26", "192.168.1.192/26"]);
assert.equal(split(net("10.0.0.0/8").net, 30).count, 4194304n);
assert.equal(split(net("10.0.0.0/8").net, 30).nets.length, 256);
assert.equal(split(net("10.0.0.0/24").net, 20).count, 0n);

// VLSM: biggest first, no overlaps, free space listed.
assert.deepEqual([1, 2, 3, 30, 62, 100].map(prefixForHosts), [32, 31, 29, 27, 26, 25]);
const v = vlsm(net("192.168.10.0/24").net, [{ name: "Link", hosts: 2 }, { name: "Office", hosts: 100 }, { name: "Store", hosts: 50 }, { name: "Too big", hosts: 500 }]);
assert.deepEqual(v.rows.map((x) => x.net && cidr(x.net)), ["192.168.10.192/31", "192.168.10.0/25", "192.168.10.128/26", null]);
assert.deepEqual(v.free.map(cidr), ["192.168.10.194/31", "192.168.10.196/30", "192.168.10.200/29", "192.168.10.208/28", "192.168.10.224/27"]);

// Join.
const nets = (...a) => a.map((x) => net(x).net);
let j = join(nets("192.168.0.0/24", "192.168.1.0/24"));
assert.deepEqual([j.exact.map(cidr), cidr(j.cover)], [["192.168.0.0/23"], "192.168.0.0/23"]);
j = join(nets("10.0.1.0/24", "10.0.3.0/24", "10.0.2.0/24", "10.0.2.128/25"));
assert.deepEqual([j.exact.map(cidr), cidr(j.cover)], [["10.0.1.0/24", "10.0.2.0/23"], "10.0.0.0/22"]);

assert.equal(bits4(net("192.168.4.77/26").addr), "11000000101010000000010001001101");
console.log("subnet tests ok");
