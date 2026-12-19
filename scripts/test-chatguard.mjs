// node scripts/test-chatguard.mjs
import assert from "node:assert/strict";
import { clean, reportText } from "../src/lib/chatguard.ts";

for (const ok of [
  "Scunthorpe, assassin, class, shitake, Dick, 192.168.1.1 sh 1 t",
  "себе хлеба, учеба, ребенок, небо, хуже, худой, художник, хутор, хуавей",
  "жидкость, шлюз 10.0.0.1, сукно, сучок, мудрый, команда, подъезд, употребить",
  "підозра, підорвати, підарка, їжа, небезпека, єдиний, стебло",
  "interface ether1 disabled=yes; a@b.com; $HOME/4e5",
])
  assert.equal(clean(ok), ok);
for (const [i, o] of [
  ["what the fuck?", "what the f•••?"],
  ["FUCKING sh1t", "F••• s•••"],
  ["Ну ты мудак, бля!", "Ну ты м•••, бля!"],
  ["пиздец, заебал", "п•••, з•••"],
  ["Ёбаный", "Ё•••"],
  ["підарас", "п•••"],
])
  assert.equal(clean(i), o);
assert.ok(!/\d+\.\d+\.\d+\.\d+/.test(reportText("1", "A", 0, "x")));
console.log("chatguard: ok");
