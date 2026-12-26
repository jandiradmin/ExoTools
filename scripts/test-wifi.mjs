// Run: node scripts/test-wifi.mjs
import assert from "node:assert/strict";
import { advise, freq, sameRadio, sameRouter, span } from "../src/lib/wifi.ts";

const n = (band, channel, width, rssi = -50, more = {}) => ({ band, channel, width, rssi, security: "", standard: "", ...more });
assert.deepEqual([freq(2, 1), freq(2, 14), freq(5, 36), freq(6, 1)], [2412, 2484, 5180, 5955]);
// Fixed blocks of 5 and 6 GHz.
assert.deepEqual(span(n(5, 36, 20)), [5170, 5190]);
for (const ch of [36, 40, 44, 48]) assert.deepEqual(span(n(5, ch, 80)), [5170, 5250]);
assert.deepEqual(span(n(5, 100, 160)), [5490, 5650]);
assert.deepEqual(span(n(5, 161, 80)), [5735, 5815]);
assert.deepEqual(span(n(5, 161, 40)), [5775, 5815]);
assert.deepEqual(span(n(6, 101, 160)), [6425, 6585]);
// 2.4 GHz: told by the beacon, or guessed.
assert.deepEqual(span(n(2, 6, 40, -50, { center: 2427 })), [2407, 2447]);
assert.deepEqual(span(n(2, 1, 40)), [2402, 2442]);
assert.deepEqual(span(n(2, 11, 40)), [2432, 2472]);
// One router with two names counts once.
const a = n(2, 1, 20, -40, { bssid: "a0:11:22:33:44:50" });
const guest = n(2, 1, 20, -41, { bssid: "a2:11:22:33:44:51" });
assert.ok(sameRadio(a, guest));
assert.ok(!sameRadio(a, { ...guest, channel: 6 }) && sameRouter(a, { ...guest, channel: 6 }));
assert.ok(!sameRouter(n(2, 1, 20), n(2, 1, 20)));
assert.equal(advise(2, [a, guest], () => false).find((x) => x.channel === 1).noise, 55);
// Your own router does not count against its channel.
assert.equal(advise(2, [a], (x) => x === a)[0].channel, 1);
assert.equal(advise(2, [a, n(2, 6, 20, -60)], () => false)[0].channel, 11);
// Channel 3 disturbs both 1 and 6.
const mid = advise(2, [n(2, 3, 20)], () => false);
assert.ok(mid.find((x) => x.channel === 1).noise > 0 && mid.find((x) => x.channel === 6).noise > 0 && mid[0].channel === 11);
// Equal: without radar first.
assert.deepEqual([advise(5, [], () => false)[0].channel, advise(5, [n(5, 36, 80)], () => false)[0].channel], [36, 149]);
assert.equal(advise(6, [], () => false)[0].channel, 5);
console.log("wifi ok");
