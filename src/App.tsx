import { SupportCard } from "./lib/support";
import { MOBILE, HAS_CHAT, HAS_WIFI, HIDDEN_ON_MOBILE } from "./lib/api";
import { ReactNode, useEffect, useRef, useState } from "react";
import "./App.css";
import { UpdateBox } from "./lib/updates";
import { Settings, SettingsBox, Theme, updateSettings, useSettings, useZoomKeys } from "./lib/settings";
import type { LangSetting } from "./lib/i18n";
import { t } from "./lib/i18n";
import logo from "./assets/logo.svg";
import { useDrawer } from "./lib/drawer";
import { CheckTool } from "./tools/CheckTool";
import { ChatTool } from "./tools/ChatTool";
import { DnsTool } from "./tools/DnsTool";
import { IpConfigTool } from "./tools/IpConfigTool";
import { LanScanTool } from "./tools/LanScanTool";
import { NetMapTool } from "./tools/NetMapTool";
import { NetMonTool } from "./tools/NetMonTool";
import { NslookupTool } from "./tools/NslookupTool";
import { PortScanTool } from "./tools/PortScanTool";
import { MyIpTool } from "./tools/MyIpTool";
import { PingTool } from "./tools/PingTool";
import { LedPingTool } from "./tools/LedPingTool";
import { SpeedTool } from "./tools/SpeedTool";
import { SubnetTool } from "./tools/SubnetTool";
import { TraceTool } from "./tools/TraceTool";
import { WhoisTool } from "./tools/WhoisTool";
import { WifiTool } from "./tools/WifiTool";

type ToolId = "check" | "myip" | "ipconfig" | "ping" | "ledping" | "traceroute" | "mtr" | "geomtr" | "nslookup" | "dns" | "whois" | "portscan" | "lanscan" | "netmap" | "subnet" | "wifi" | "netmon" | "speed" | "lanchat";

const icon = (d: string) => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);

// Labels and hints are English keys, translated with t() where they are rendered.
const ALL_TOOLS: { id: ToolId; label: string; hint: string; icon: ReactNode; el: () => ReactNode }[] = [
  { id: "check", label: "Internet check", hint: "what is wrong, in plain words", icon: icon("M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M8 12.500l2.700 2.700L16 9.500"), el: () => <CheckTool /> },
  { id: "lanscan", label: "LAN scan", hint: "devices on LAN (ARP)", icon: icon("M10 3h4v4h-4z M3 17h4v4H3z M17 17h4v4h-4z M12 7v5 M5 17v-5h14v5"), el: () => <LanScanTool /> },
  { id: "netmap", label: "Network map", hint: "devices around the router", icon: icon("M12 9.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5z M12 9.500V5 M9.800 13.300L6 16 M14.200 13.300L18 16 M12 5a1.500 1.500 0 1 0 0-3 1.500 1.500 0 0 0 0 3z M4.700 18.500a1.500 1.500 0 1 0 0-3 1.500 1.500 0 0 0 0 3z M19.300 18.500a1.500 1.500 0 1 0 0-3 1.500 1.500 0 0 0 0 3z"), el: () => <NetMapTool /> },
  { id: "wifi", label: "Wi-Fi channels", hint: "networks around, 2.4 / 5 / 6 GHz", icon: icon("M2.500 9a14 14 0 0 1 19 0 M5.500 12.500a9.500 9.500 0 0 1 13 0 M8.700 16a5 5 0 0 1 6.600 0 M12 19.500v.01"), el: () => <WifiTool /> },
  { id: "myip", label: "My IP", hint: "public IP, geo, interfaces", icon: icon("M12 21s-7-6.2-7-11a7 7 0 1 1 14 0c0 4.8-7 11-7 11z M12 10.5a2 2 0 1 0 0-.01"), el: () => <MyIpTool /> },
  { id: "ipconfig", label: "IP Config", hint: "interfaces, gateway, DNS", icon: icon("M3 6h18v10H3z M8 20h8 M12 16v4"), el: () => <IpConfigTool /> },
  { id: "subnet", label: "Subnet calculator", hint: "mask, range, split, VLSM", icon: icon("M4 7h7 M4 12h7 M4 17h7 M14 20l6-16"), el: () => <SubnetTool /> },
  { id: "ping", label: "Ping", hint: "ICMP / TCP", icon: icon("M3 12h4l3-8 4 16 3-8h4"), el: () => <PingTool /> },
  { id: "ledping", label: "LED Ping", hint: "blink a switch port LED", icon: icon("M12 4a5 5 0 0 0-3 9v3h6v-3a5 5 0 0 0-3-9z M10 19h4 M3 9h2 M19 9h2 M5.6 3.6l1.4 1.4 M18.4 3.6L17 5"), el: () => <LedPingTool /> },
  { id: "traceroute", label: "Traceroute", hint: "route to host", icon: icon("M4 19h4v-4h4v-4h4V7h4"), el: () => <TraceTool mode="traceroute" /> },
  { id: "mtr", label: "MTR", hint: "live per-hop stats", icon: icon("M4 6h16M4 12h10M4 18h6"), el: () => <TraceTool mode="mtr" /> },
  { id: "geomtr", label: "Geo MTR", hint: "MTR + map + ASN", icon: icon("M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M3 12h18 M12 3c3 3.5 3 14.5 0 18 M12 3c-3 3.5-3 14.5 0 18"), el: () => <TraceTool mode="geomtr" /> },
  { id: "nslookup", label: "NSLookup", hint: "name ⇄ address", icon: icon("M7 7h10l-3-3 M17 17H7l3 3"), el: () => <NslookupTool /> },
  { id: "dns", label: "DNS (dig)", hint: "records, resolvers", icon: icon("M4 7h16M4 12h16M4 17h10"), el: () => <DnsTool /> },
  { id: "whois", label: "Whois", hint: "domain, IP, ASN", icon: icon("M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M20 20l-4-4"), el: () => <WhoisTool /> },
  { id: "portscan", label: "Port scan", hint: "nmap-style TCP scan", icon: icon("M4 4h6v6H4z M14 4h6v6h-6z M4 14h6v6H4z M14 14h6v6h-6z"), el: () => <PortScanTool /> },
  { id: "netmon", label: "Net monitor", hint: "apps using the network", icon: icon("M3 20h18 M6 16v-4 M10 16V8 M14 16v-6 M18 16V5"), el: () => <NetMonTool /> },
  { id: "speed", label: "Speed test", hint: "down / up / ping", icon: icon("M12 14l4-6 M4.9 19a9 9 0 1 1 14.2 0"), el: () => <SpeedTool /> },
  { id: "lanchat", label: "LAN Chat", hint: "messages and files on LAN", icon: icon("M4 5h16v11H11l-4 4v-4H4z M8 9h8 M8 12h5"), el: () => <ChatTool /> },
];

const TOOLS = ALL_TOOLS.filter((t) => (t.id !== "lanchat" || HAS_CHAT) && (t.id !== "wifi" || HAS_WIFI) && !(MOBILE && HIDDEN_ON_MOBILE.includes(t.id)));

const savedTool: ToolId = (() => {
  try {
    const t = localStorage.getItem("exotools.tool") as ToolId | null;
    return t && TOOLS.some((x) => x.id === t) ? t : "myip";
  } catch {
    return "myip";
  }
})();

export default function App() {
  const [active, setActive] = useState<ToolId>(savedTool);
  // Tools stay mounted after the first visit so running jobs and results survive tab switches.
  const [visited, setVisited] = useState<Set<ToolId>>(new Set([savedTool]));
  // Phones: the tool list slides in from the left, by the button in the top bar or a swipe.
  const [menu, setMenu] = useState(false);
  const drawer = useRef<HTMLElement>(null);
  useDrawer(drawer, menu, setMenu);
  // Chat messages that came while another tool was open.
  const [unread, setUnread] = useState(0);
  useZoomKeys();
  // Re-render everything when the language (or another setting) changes.
  useSettings();
  // Back / forward through the tools you opened (Backspace, mouse side buttons, ⌘[ ⌘]).
  const activeRef = useRef(active);
  const backStack = useRef<ToolId[]>([]);
  const fwdStack = useRef<ToolId[]>([]);
  const select = (id: ToolId, how: "go" | "back" | "forward" = "go") => {
    setMenu(false);
    const cur = activeRef.current;
    if (id !== cur) {
      if (how === "go") {
        backStack.current.push(cur);
        if (backStack.current.length > 50) backStack.current.shift();
        fwdStack.current = [];
      } else if (how === "back") fwdStack.current.push(cur);
      else backStack.current.push(cur);
    }
    activeRef.current = id;
    if (id === "lanchat") setUnread(0);
    setActive(id);
    setVisited((v) => new Set(v).add(id));
    try {
      localStorage.setItem("exotools.tool", id);
    } catch {
      /* storage unavailable */
    }
  };

  // Put the cursor into the active tool's main input whenever a tool is opened.
  useEffect(() => {
    const t = setTimeout(() => {
      const el = document.querySelector<HTMLInputElement>(`section[data-tool="${active}"] input[data-main]`);
      el?.focus();
      el?.select();
    }, 0);
    return () => clearTimeout(t);
  }, [active]);

  useEffect(() => {
    const go = (dir: "back" | "forward") => {
      const stack = dir === "back" ? backStack : fwdStack;
      const id = stack.current.pop();
      if (id) select(id, dir);
      return !!id;
    };
    const editable = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      if (!el) return null;
      if (el.isContentEditable) return el;
      if (el instanceof HTMLTextAreaElement) return el;
      if (el instanceof HTMLInputElement && !["checkbox", "radio", "button", "submit", "range"].includes(el.type)) return el;
      return null;
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if ((mod && e.key === "[") || (e.altKey && e.key === "ArrowLeft")) {
        if (go("back")) e.preventDefault();
        return;
      }
      if ((mod && e.key === "]") || (e.altKey && e.key === "ArrowRight")) {
        if (go("forward")) e.preventDefault();
        return;
      }
      if (e.key !== "Backspace" || mod || e.altKey || e.shiftKey) return;
      // In a text field Backspace only deletes text, also when the field is already empty.
      if (editable(e.target) || e.repeat) return;
      if (go("back")) e.preventDefault();
    };
    // Mouse side buttons: 3 = Back, 4 = Forward.
    const onMouse = (e: MouseEvent) => {
      if (e.button === 3 || e.button === 4) {
        e.preventDefault();
        if (e.type === "mouseup") go(e.button === 3 ? "back" : "forward");
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onMouse);
    window.addEventListener("mouseup", onMouse);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onMouse);
      window.removeEventListener("mouseup", onMouse);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Open a tool and run it on `query` (or press its main button when there is none). */
  const runIn = (id: ToolId, query: string) => {
    select(id);
    setTimeout(() => {
      const sec = document.querySelector(`section[data-tool="${id}"]`);
      const el = sec?.querySelector<HTMLInputElement>("input[data-main]");
      if (el && query) {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, query);
        el.dispatchEvent(new Event("input", { bubbles: true }));
        setTimeout(() => el.form?.requestSubmit(), 100);
      } else sec?.querySelector<HTMLButtonElement>(".btn.primary")?.click();
      el?.blur();
    }, 300);
  };

  // Other tools ask to open one (e.g. Net monitor → Whois for an IP).
  useEffect(() => {
    const on = (e: Event) => {
      const { tool, query } = (e as CustomEvent<{ tool: ToolId; query: string }>).detail;
      if (TOOLS.some((t) => t.id === tool)) runIn(tool, query);
    };
    const show = (e: Event) => select((e as CustomEvent<ToolId>).detail);
    const onUnread = () => activeRef.current !== "lanchat" && setUnread((n) => n + 1);
    window.addEventListener("exotools:open", on);
    window.addEventListener("exotools:show", show);
    window.addEventListener("exotools:unread", onUnread);
    return () => {
      window.removeEventListener("exotools:open", on);
      window.removeEventListener("exotools:show", show);
      window.removeEventListener("exotools:unread", onUnread);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Screenshot build only (VITE_SHOTS='[[toolId, query, seconds, opts?], …]'): walk through the tools on a
  // fixed schedule. opts: theme / lang / zoom to switch first, settings (open or close the Settings panel),
  // noRun (only show the tool). Build it with its own identifier so it does not touch the installed app's data.
  useEffect(() => {
    if (!import.meta.env.VITE_SHOTS) return;
    type Opts = { theme?: Theme; lang?: LangSetting; zoom?: number; settings?: boolean; noRun?: boolean };
    const plan: [ToolId, string, number, Opts?][] = JSON.parse(import.meta.env.VITE_SHOTS);
    import("@tauri-apps/api/window").then(({ getCurrentWindow, LogicalSize }) =>
      getCurrentWindow().setSize(new LogicalSize(1240, 820)).catch(() => {}),
    );
    let at = 2000;
    const timers = plan.map(([id, query, secs, o = {}]) => {
      const when = at;
      at += secs * 1000;
      return setTimeout(() => {
        const patch: Partial<Settings> = {};
        if (o.theme) patch.theme = o.theme;
        if (o.lang) patch.lang = o.lang;
        if (o.zoom) patch.zoom = o.zoom;
        if (Object.keys(patch).length) updateSettings(patch);
        if (o.noRun) select(id);
        else runIn(id, query);
        const panelOpen = !!document.querySelector('.upd-panel[role="dialog"]');
        if (o.settings !== undefined && o.settings !== panelOpen)
          setTimeout(() => {
            const btns = [...document.querySelectorAll<HTMLButtonElement>(".sidebar-foot .upd-link")];
            btns[btns.length - 1]?.click();
          }, 500);
      }, when);
    });
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className={"app" + (menu ? " menu-open" : "")}>
      <div className="menu-shade" onClick={() => setMenu(false)} />
      <nav className="sidebar" ref={drawer}>
        <div className="brand">
          <img className="logo" src={logo} alt="" width={40} height={40} />
          <div>
            <div className="brand-name">ExoIPtools</div>
            <div className="brand-sub">Exo Network Tools</div>
          </div>
          <button type="button" className="mobile-menu menu-close" onClick={() => setMenu(false)} aria-label={t("Close")}>
            <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
              <path d="M4 4l12 12M16 4L4 16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        {TOOLS.map((tool) => (
          <button key={tool.id} className={"nav" + (active === tool.id ? " active" : "")} onClick={() => select(tool.id)}>
            {tool.icon}
            <span>
              <span className="nav-label">{t(tool.label)}</span>
              <span className="nav-hint">{t(tool.hint)}</span>
            </span>
            {tool.id === "lanchat" && unread ? <span className="nav-badge">{unread > 99 ? "99+" : unread}</span> : null}
          </button>
        ))}
        <UpdateBox>
          <SettingsBox />
        </UpdateBox>
      </nav>
      <main className="content" inert={menu}>
        <header className="mobile-bar">
          <button type="button" className="mobile-menu" onClick={() => setMenu(true)} aria-label={t("All tools")}>
            <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
              <path d="M3 5h14M3 10h14M3 15h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
            {unread ? <span className="nav-badge" /> : null}
          </button>
          <span className="mobile-title">{t(TOOLS.find((tool) => tool.id === active)?.label ?? "")}</span>
          <img className="logo" src={logo} alt="" width={28} height={28} />
        </header>
        {TOOLS.filter((tool) => visited.has(tool.id)).map((tool) => (
          <section key={tool.id} data-tool={tool.id} hidden={tool.id !== active} className="panel">
            {!["check", "myip", "speed", "ipconfig"].includes(tool.id) ? <h1>{t(tool.label)}</h1> : null}
            {tool.el()}
          </section>
        ))}
      </main>
      <SupportCard />
    </div>
  );
}
