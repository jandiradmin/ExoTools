// node scripts/test-linkify.mjs
import assert from "node:assert/strict";
import { linkify } from "../src/lib/linkify.ts";

const short = (s) =>
  linkify(s)
    .filter((p) => p.kind !== "text")
    .map((p) => p.kind + " " + (p.url ?? p.net ?? (p.web === `http://${p.addr}` || p.web === `https://${p.addr}` ? p.addr : `${p.addr} ${p.web}`)));
const check = (s, ...want) => {
  assert.deepEqual(short(s), want, s);
  assert.equal(linkify(s).map((p) => p.text).join(""), s);
};
check("роутер 192.168.1.1, смотри", "addr 192.168.1.1");
check("(10.0.0.1)", "addr 10.0.0.1");
check("ip=10.0.0.1;1.1.1.1,8.8.8.8.", "addr 10.0.0.1", "addr 1.1.1.1", "addr 8.8.8.8");
check("192.168.1.1:8080/admin", "addr 192.168.1.1 http://192.168.1.1:8080/admin");
check("192.168.1.1:443", "addr 192.168.1.1 https://192.168.1.1:443");
check("сеть 192.168.4.0/24 и fd00::/8", "net 192.168.4.0/24", "net fd00::/8");
check("fe80::1%en0 2606:4700:4700::1111", "addr fe80::1%en0 http://[fe80::1]/", "addr 2606:4700:4700::1111 http://[2606:4700:4700::1111]/");
check("см. https://exokey.top/exotools/.", "url https://exokey.top/exotools/");
check("(https://ru.wikipedia.org/wiki/IP_(x))", "url https://ru.wikipedia.org/wiki/IP_(x)");
check("вот:http://192.168.1.1/a?b=1,2&c", "url http://192.168.1.1/a?b=1,2&c");
check("www.exokey.top и exokey.top/exotools", "url https://www.exokey.top", "addr exokey.top https://exokey.top/exotools");
check("nas.local пример.укр", "addr nas.local", "addr xn--e1afmkfd.xn--j1amh https://пример.укр");
check("a\n  b   10.1.1.1  c\n", "addr 10.1.1.1");
for (const no of [
  "12:30:45 1.17.0 999.1.1.1 1.2.3.4.5 01.02.03.04",
  "aa:bb:cc:dd:ee:ff 11-22-33-44-55-66 std::vector :: ::",
  "report.txt main.rs ExoIPtools.app т.е. и/или 3.5 a.b",
  "javascript:alert(1) file:///etc/passwd ftp://x http:// https:///",
  "",
])
  check(no);
console.log("linkify: ok");
