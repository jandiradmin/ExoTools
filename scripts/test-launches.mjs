// Run: node scripts/test-launches.mjs
import assert from "node:assert/strict";
import { isTurn, neverAgain, tick } from "../src/lib/launches.ts";

const box = {};
const store = { getItem: (k) => box[k] ?? null, setItem: (k, v) => void (box[k] = v) };
const asked = [];
for (let i = 1; i <= 35; i++) if (isTurn(tick(store))) asked.push(i);
assert.deepEqual(asked, [10, 20, 30]);
neverAgain(store);
for (let i = 1; i <= 25; i++) assert.equal(isTurn(tick(store)), false);
box["exotools.launches"] = "junk";
assert.equal(tick(store), 1);
const broken = { getItem: () => { throw new Error("no storage"); }, setItem: () => { throw new Error("no storage"); } };
assert.equal(isTurn(tick(broken)), false);
neverAgain(broken);
console.log("launches ok");
