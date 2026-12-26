// Run: node scripts/test-coverage.mjs
import assert from "node:assert/strict";
import { advice, change, colour, compare, emptyPlan, estimate, fromFile, nextName, signalHue, summary, toFile, toVisit } from "../src/lib/coverage.ts";

const p = (x, y, rssi, more = {}) => ({ x, y, rssi, band: 5, channel: 36, ssid: "Home", bssid: null, at: 1, ...more });
assert.equal(estimate([], 0.5, 0.5, 1), null);
const two = [p(0, 0.5, -40), p(1, 0.5, -80)];
// At a point: its own value. In the middle: the mean. Closer to the strong one: stronger.
assert.ok(Math.abs(estimate(two, 0, 0.5, 1).rssi + 40) < 0.1);
assert.ok(Math.abs(estimate(two, 0.5, 0.5, 1).rssi + 60) < 0.01);
assert.ok(estimate(two, 0.25, 0.5, 1).rssi > -50);
// Never outside of what was measured.
for (let x = 0; x <= 1; x += 0.05) for (let y = 0; y <= 1; y += 0.1) { const r = estimate(two, x, y, 0.6).rssi; assert.ok(r <= -40 && r >= -80); }
// Height counts by the shape of the plan.
assert.ok(Math.abs(estimate([p(0, 0, -50)], 0, 1, 0.5).near - 0.5) < 1e-9);
assert.deepEqual([signalHue(-100), signalHue(-30)], [0, 140]);
for (let r = -99; r < -30; r++) assert.ok(signalHue(r) >= signalHue(r - 1));
let s = summary([p(0.2, 0.5, -50), p(0.8, 0.5, -85, { band: 2 })], 0.7);
assert.deepEqual([s.count, s.weakest.rssi, s.bands], [2, -85, [2, 5]]);
assert.ok(s.good > 30 && s.good < 70);
assert.equal(summary([], 1), null);
// Before and after: stronger is a plus; a place without a point in one of the rounds says nothing.
const [weak, strong] = [[p(0.5, 0.5, -80)], [p(0.5, 0.5, -60)]];
assert.ok(Math.abs(change(weak, strong, 0.5, 0.5, 1).db - 20) < 1e-9);
assert.equal(change(weak, [p(0, 0, -60)], 0.5, 0.5, 1), null);
assert.deepEqual(compare(weak, strong, 1), { better: 100, worse: 0, mean: 20 });
assert.deepEqual(compare(strong, weak, 1), { better: 0, worse: 100, mean: -20 });
assert.deepEqual(compare(weak, [p(0.5, 0.5, -78)], 1), { better: 0, worse: 0, mean: 2 });
assert.equal(compare(weak, [], 1), null);
assert.match(colour(strong, weak, 0.5, 0.5, 1), /^hsl\(140 /);
assert.match(colour(weak, strong, 0.5, 0.5, 1), /^hsl\(0 /);
assert.equal(colour(weak, null, 0, 0, 1), null);
// Places left to visit; the same place needs no pixel precision.
assert.deepEqual(toVisit(two, [p(0.01, 0.51, -70)], 1), [two[1]]);
assert.deepEqual(toVisit(two, [], 1), two);
assert.equal(nextName([{ name: "2", points: [] }, { name: "Shelf", points: [] }]), "3");
assert.equal(nextName([]), "1");
// Advice.
const says = (points, router) => advice({ name: "1", points, router }, 0.7).map((a) => a.text.slice(0, 30)).join("|");
const home = (v) => v.map((r, i) => p(0.1 + 0.2 * (i % 5), i < 5 ? 0.2 : 0.8, r));
const mixed = home([-40, -50, -60, -70, -80, -45, -55, -62, -72, -82]);
assert.deepEqual(advice({ name: "1", points: [] }, 1), []);
assert.match(says(home(Array(10).fill(-50))), /^The signal is good at every[^|]*$/);
assert.match(says(mixed), /^Weak signal at.*\|Mark where the router/);
assert.match(says(mixed, [0.1, 0.2]), /^Weak signal at[^|]*\|The router stands far/);
assert.match(says(mixed, [0.5, 0.5]), /^Weak signal at[^|]*\|The router already stands/);
assert.match(says(home(Array(10).fill(-62)), [0.1, 0.2]), /The signal is low even next/);
assert.match(says([p(0.5, 0.5, -50, { band: 2 })]), /^At \{n\} places the device[^|]*\|Few points/);
// Saved and opened again: the same.
const plan = { image: "data:image/jpeg;base64,AAAA", ratio: 0.7, rooms: [[0, 0, 0.5, 0.5]], rounds: [{ name: "Before", points: two, router: [0.2, 0.3] }, { name: "After", points: [] }] };
assert.deepEqual(fromFile(toFile(plan)), plan);
assert.deepEqual(fromFile(toFile(emptyPlan())), emptyPlan());
// Foreign and broken files.
for (const t of ["", "{}", "[]", "null", '{"exoiptools":"map"}', '{"exoiptools":"coverage","ratio":0,"rounds":[]}']) assert.equal(fromFile(t), null, t);
const bad = fromFile(JSON.stringify({ exoiptools: "coverage", ratio: 1, image: "https://example.com/a.png", rooms: [[0, 0, 5, 1], "x"], rounds: [{ points: [{ x: 2, y: 0, rssi: -5, band: 5 }, null] }, null] }));
assert.deepEqual([bad.image, bad.rooms, bad.rounds[0].points, bad.rounds.length], [null, [], [], 2]);
console.log("coverage ok");
