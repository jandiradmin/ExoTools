// node scripts/test-cleanhost.mjs — the table is shared with clean_tests in src-tauri/src/lib.rs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cleanDnsServer, cleanHost } from "../src/lib/cleanhost.ts";

const table = JSON.parse(readFileSync(new URL("./cleanhost.json", import.meta.url), "utf8"));
for (const [i, want] of table) {
  // Only the page writes AS numbers in capitals.
  assert.equal(cleanHost(i), want.replace(/^as(\d+)$/, "AS$1"), JSON.stringify(i));
  assert.equal(cleanHost(cleanHost(i)), cleanHost(i), "twice " + JSON.stringify(i));
}
for (const [i, want] of [
  ["", ""], ["1,1,1,1", "1.1.1.1"], ["@ns1.Example.com. ", "ns1.example.com"], ["1.1.1.1\\\\", "1.1.1.1"], ["1.1.1.1:5353", "1.1.1.1:5353"],
  ["[2001:db8::1]:53", "[2001:db8::1]:53"], ["2001:db8::1", "2001:db8::1"], ["ns1.example.com]\\", "ns1.example.com"],
])
  assert.equal(cleanDnsServer(i), want, i);
console.log("cleanhost ok:", table.length);
