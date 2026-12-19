import { STORE } from "./api";

type Logo = "windows" | "apple" | "android" | "linux" | "router" | "nas" | "tv" | "unknown";

const APPLE =
  "M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701";

/** The drawing itself, 24 x 24, to put into another SVG. App Store builds get a plain screen instead of other companies' logos. */
export function LogoPicture({ logo }: { logo?: string | null }) {
  let kind = (logo ?? "unknown") as Logo;
  const line = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round" } as const;
  const screen = (
    <g {...line}>
      <rect x="3" y="4" width="18" height="12" rx="1.5" />
      <path d="M8 20h8M12 16v4" />
    </g>
  );
  const pics: Record<Logo, React.ReactNode> = {
    windows: <path fill="#1f8fe5" d="M2 2h9.4v9.4H2zM12.6 2H22v9.4h-9.4zM2 12.6h9.4V22H2zM12.6 12.6H22V22h-9.4z" />,
    apple: <path fill="currentColor" d={APPLE} />,
    android: (
      <g>
        <path fill="#3ddc84" d="M1.5 18.5a10.5 10.5 0 0 1 21 0z" />
        <path {...line} stroke="#3ddc84" d="M6.6 10.2 4.6 6.6M17.4 10.2l2-3.6" />
        <circle cx="7.6" cy="14.2" r="1.1" fill="#10331f" />
        <circle cx="16.4" cy="14.2" r="1.1" fill="#10331f" />
      </g>
    ),
    linux: (
      <g>
        <path fill="#1d1f23" stroke="#8a8f98" strokeWidth=".7" d="M12 1.5c-2.9 0-4.4 2.1-4.4 5 0 3-.7 4.4-2.1 6.8C4.2 15.500 4 17.700 4.800 19.500h14.400c.8-1.800.6-4-.7-6.200-1.400-2.400-2.100-3.800-2.100-6.800 0-2.900-1.500-5-4.400-5z" />
        <path fill="#f4f4f2" d="M12 9.500c-2.400 0-4.500 4.200-4.500 7.200 0 2.600 2 4.300 4.500 4.300s4.500-1.700 4.500-4.300c0-3-2.100-7.200-4.500-7.200z" />
        <circle cx="10.300" cy="6" r="1.200" fill="#f4f4f2" />
        <circle cx="13.700" cy="6" r="1.200" fill="#f4f4f2" />
        <circle cx="10.500" cy="6.100" r=".5" fill="#1d1f23" />
        <circle cx="13.500" cy="6.100" r=".5" fill="#1d1f23" />
        <path fill="#f5b31b" d="M9.800 8.200 12 7.200l2.200 1-2.200 1.600zM3.200 20.200l2.900-2.600 3.300 3.700-1.600 1.500zM20.800 20.200l-2.900-2.600-3.300 3.700 1.600 1.500z" />
      </g>
    ),
    router: (
      <g {...line}>
        <rect x="2.500" y="13" width="19" height="7" rx="1.500" />
        <path d="M6.500 16.500h.01M10 16.500h.01M17 13V8M14 6.200a4.300 4.300 0 0 1 6 0" />
      </g>
    ),
    nas: (
      <g {...line}>
        <rect x="4" y="3" width="16" height="18" rx="1.500" />
        <path d="M4 9h16M4 15h16M7.500 6h.01M7.500 12h.01M7.500 18h.01" />
      </g>
    ),
    tv: (
      <g {...line}>
        <rect x="2" y="4" width="20" height="13" rx="1.500" />
        <path d="M7 21h10" />
      </g>
    ),
    unknown: (
      <g {...line}>
        <circle cx="12" cy="12" r="9.500" />
        <path d="M9.300 9.500a2.700 2.700 0 1 1 4 2.400c-.9.500-1.300 1-1.300 1.900M12 17h.01" />
      </g>
    ),
  };
  if (!(kind in pics)) kind = "unknown";
  const trademark = kind === "windows" || kind === "apple" || kind === "android" || kind === "linux";
  return <>{STORE && trademark ? screen : pics[kind]}</>;
}

/** Logo of a device's operating system. */
export function OsLogo({ logo }: { logo?: string | null }) {
  return (
    <svg className="oslogo" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <LogoPicture logo={logo} />
    </svg>
  );
}
