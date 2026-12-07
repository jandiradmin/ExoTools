import { useEffect, useState } from "react";
import { api, errText, Iface, IpConfig } from "../lib/api";
import { CopyButton, ErrorBox, Copyable } from "../lib/ui";
import { t } from "../lib/i18n";

function bytes(n?: number | null) {
  if (n == null) return "—";
  const u = [t("B"), t("KB"), t("MB"), t("GB"), t("TB")];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 && i ? 1 : 0)} ${u[i]}`;
}

function IfaceCard({ i }: { i: Iface }) {
  const title = i.friendlyName && i.friendlyName !== i.name ? `${i.friendlyName} (${i.name})` : i.name;
  return (
    <div className={"card" + (i.up ? "" : " faded")}>
      <div className="card-title">
        <span className={"dot " + (i.up && i.running ? "on" : "off")} />
        {title}
        {i.default ? <span className="pill">{t("default")}</span> : null}
        <span className="muted">{i.kind}</span>
      </div>
      <dl className="kv">
        {i.description ? (
          <>
            <dt>{t("Description")}</dt>
            <dd>{i.description}</dd>
          </>
        ) : null}
        {i.ipv4.map((a) => (
          <div key={a.ip} style={{ display: "contents" }}>
            <dt>IPv4</dt>
            <dd className="mono">
              <Copyable value={a.ip}>
                {a.ip}/{a.prefix}
              </Copyable>{" "}
              <span className="muted">{t("mask {mask}", { mask: a.netmask })}</span>
            </dd>
          </div>
        ))}
        {i.ipv6.map((a) => (
          <div key={a.ip} style={{ display: "contents" }}>
            <dt>IPv6</dt>
            <dd className="mono">
              <Copyable value={a.ip}>
                {a.ip}/{a.prefix}
              </Copyable>
            </dd>
          </div>
        ))}
        {i.mac ? (
          <>
            <dt>MAC</dt>
            <dd className="mono">
              <Copyable value={i.mac} />
            </dd>
          </>
        ) : null}
        {i.gatewayIp.length ? (
          <>
            <dt>{t("Gateway")}</dt>
            <dd className="mono">
              {i.gatewayIp.map((g, n) => (
                <span key={g}>
                  {n ? ", " : ""}
                  <Copyable value={g} />
                </span>
              ))}
              {i.gatewayMac ? (
                <span className="muted">
                  {" "}
                  (<Copyable value={i.gatewayMac} />)
                </span>
              ) : null}
            </dd>
          </>
        ) : null}
        {i.dns.length ? (
          <>
            <dt>DNS</dt>
            <dd className="mono">
              {i.dns.map((d, n) => (
                <span key={d}>
                  {n ? ", " : ""}
                  <Copyable value={d} />
                </span>
              ))}
            </dd>
          </>
        ) : null}
        <dt>{t("State")}</dt>
        <dd>
          {i.state}
          {i.mtu ? <span className="muted"> · MTU {i.mtu}</span> : null}
          {i.speedMbps ? <span className="muted"> · {i.speedMbps >= 1000 ? `${i.speedMbps / 1000} Gbps` : `${i.speedMbps} Mbps`}</span> : null}
          {i.dhcp != null ? <span className="muted"> · DHCP {i.dhcp ? t("on") : t("off")}</span> : null}
        </dd>
        {i.rxBytes != null ? (
          <>
            <dt>{t("Traffic")}</dt>
            <dd>
              ↓ {bytes(i.rxBytes)} &nbsp; ↑ {bytes(i.txBytes)}
            </dd>
          </>
        ) : null}
      </dl>
    </div>
  );
}

export function IpConfigTool() {
  const [cfg, setCfg] = useState<IpConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setCfg(await api.ipConfig());
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
  }, []);

  // Hide down / address-less virtual interfaces unless asked.
  const active = (i: Iface) => i.default || (i.up && (i.ipv4.length > 0 || i.ipv6.some((a) => !a.ip.startsWith("fe80"))));
  const list = cfg ? (showAll ? cfg.interfaces : cfg.interfaces.filter(active)) : [];
  const hidden = cfg ? cfg.interfaces.length - cfg.interfaces.filter(active).length : 0;

  const text = () =>
    !cfg
      ? ""
      : [
          `Host name . . . . : ${cfg.hostname}`,
          `OS  . . . . . . . : ${cfg.os}`,
          `Default gateway . : ${cfg.gateway.join(", ")}`,
          `DNS servers . . . : ${cfg.dnsServers.join(", ")}`,
          ...(cfg.searchDomains.length ? [`Search domains  . : ${cfg.searchDomains.join(", ")}`] : []),
          "",
          ...cfg.interfaces.flatMap((i) => [
            `${i.friendlyName ?? i.name} (${i.name}) — ${i.kind}${i.default ? " [default]" : ""}`,
            `   State . . . . : ${i.state}${i.mtu ? `, MTU ${i.mtu}` : ""}`,
            ...(i.mac ? [`   MAC . . . . . : ${i.mac}`] : []),
            ...i.ipv4.map((a) => `   IPv4  . . . . : ${a.ip}/${a.prefix} (mask ${a.netmask})`),
            ...i.ipv6.map((a) => `   IPv6  . . . . : ${a.ip}/${a.prefix}`),
            ...(i.gatewayIp.length ? [`   Gateway . . . : ${i.gatewayIp.join(", ")}`] : []),
            ...(i.dns.length ? [`   DNS . . . . . : ${i.dns.join(", ")}`] : []),
            "",
          ]),
        ].join("\n");

  return (
    <div className="tool">
      <div className="toolbar">
        <h2>{t("IP Config")}</h2>
        <span className="spacer" />
        <label className="checks">
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> {t("Show all interfaces")}
          {hidden && !showAll ? <span className="muted">({t("{n} hidden", { n: hidden })})</span> : null}
        </label>
        <CopyButton text={text} label={t("Copy all")} />
        <button className="btn ghost" onClick={load} disabled={loading}>
          {loading ? <span className="spinner" /> : null} {t("Refresh")}
        </button>
      </div>
      <ErrorBox error={error} />

      {cfg ? (
        <div className="stats">
          <div className="stat">
            <div className="stat-label">{t("Host name")}</div>
            <div className="stat-value small mono">
              <Copyable value={cfg.hostname} />
            </div>
          </div>
          <div className="stat">
            <div className="stat-label">{t("Default interface")}</div>
            <div className="stat-value small mono">{cfg.defaultInterface ?? "—"}</div>
          </div>
          <div className="stat">
            <div className="stat-label">{t("Gateway")}</div>
            <div className="stat-value small mono">{cfg.gateway.filter((g) => !g.includes(":"))[0] ?? cfg.gateway[0] ?? "—"}</div>
          </div>
          <div className="stat">
            <div className="stat-label">{t("DNS servers")}</div>
            <div className="stat-value small mono">{cfg.dnsServers.join(", ") || "—"}</div>
          </div>
        </div>
      ) : null}

      <div className="grid2">
        {list.map((i) => (
          <IfaceCard key={i.index + i.name} i={i} />
        ))}
      </div>
    </div>
  );
}
