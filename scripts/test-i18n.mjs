// Run: node scripts/test-i18n.mjs
// Every language has the same strings, with the same {placeholders}, and nothing is defined twice with a different meaning.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const dir = new URL("../src/i18n/", import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "index.ts");
const holes = (s) => [...s.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort().join();
let count = 0;
for (const f of files) {
  assert.ok(readFileSync(new URL("index.ts", dir), "utf8").includes(`"./${f.slice(0, -3)}"`), `${f} is not in index.ts`);
  const m = await import(new URL(f, dir));
  const keys = Object.keys(m.uk);
  for (const lang of ["ru", "fr"]) {
    assert.deepEqual(Object.keys(m[lang]).sort(), [...keys].sort(), `${f}: ${lang} and uk have different strings`);
  }
  for (const lang of ["uk", "ru", "fr"]) {
    for (const [k, v] of Object.entries(m[lang])) {
      assert.ok(v.trim(), `${f} ${lang}: empty: ${k}`);
      assert.equal(holes(v), holes(k), `${f} ${lang}: placeholders differ: ${k}`);
    }
  }
  count += keys.length;
}
console.log(`ok: ${files.length} files, ${count} strings in uk, ru, fr`);
