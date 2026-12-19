/* LAN Chat: hiding offensive words, blocked people, reports. */

export interface BlockedPerson {
  device: string | null;
  ip: string;
  name: string;
}

const DEVICE_KEY = "exotools.chat.device";
const BLOCKED_KEY = "exotools.chat.blocked";
const FILTER_KEY = "exotools.chat.filter";

/** A random id of this copy, so that a block outlives a restart. It is sent only to people in the same room. */
export function deviceId(): string {
  let id = localStorage.getItem(DEVICE_KEY);
  if (!id || !/^[0-9a-f]{32}$/.test(id)) {
    id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
    localStorage.setItem(DEVICE_KEY, id);
  }
  return id;
}

export function loadBlocked(): BlockedPerson[] {
  try {
    const l: unknown = JSON.parse(localStorage.getItem(BLOCKED_KEY) ?? "[]");
    if (!Array.isArray(l)) return [];
    return l
      .filter((b) => b && typeof b.ip === "string" && typeof b.name === "string")
      .map((b) => ({ ip: b.ip, name: b.name, device: typeof b.device === "string" ? b.device : null }));
  } catch {
    return [];
  }
}
export function saveBlocked(l: BlockedPerson[]) {
  localStorage.setItem(BLOCKED_KEY, JSON.stringify(l));
}

export const loadFilter = () => localStorage.getItem(FILTER_KEY) !== "off";
export const saveFilter = (on: boolean) => localStorage.setItem(FILTER_KEY, on ? "on" : "off");

// Whole words only, so that "Scunthorpe", "хлеба" or "жидкость" stay as they are.
const BAD = [
  /^(mother)?fuck\w*$/,
  /^(bull)?shit(s|ty|head|heads)?$/,
  /^bitch(es|y)?$/,
  /^cunts?$/,
  /^assholes?$/,
  /^bastards?$/,
  /^whores?$/,
  /^slut(s|ty)?$/,
  /^nigg(er|a)s?$/,
  /^fag(got)?s?$/,
  /^retard(s|ed)?$/,
  /^(на|по|ни|о|до)?ху[йяеюєї][а-яіїєґ]*$/,
  /^(от|за|вы|ви|у|до|на|с|рас|роз|о|при|под|пере)?п[иі]зд[а-яіїєґ]*$/,
  /^(за|вы|ви|у|до|на|отъ|въ|съ|разъ|объ|долбо|від)?[еєї]б(а|у|е|и|і|л|н|к|о|ш|т)[а-яіїєґ]*$/,
  /^бл(яд|ят)[а-яіїєґ]*$/,
  /^муд(ак|ач|ил|озвон)[а-яіїєґ]*$/,
  /^п[иі]д[оа]р(а|ы|и|у|ом|ов|ів|ас[а-яіїєґ]*)?$/,
  /^сук(а|и|у|ой|ою|ин[а-яіїєґ]*)$/,
  /^сучк[а-яіїєґ]*$/,
  /^г[ао]ндон[а-яіїєґ]*$/,
  /^шлюх[а-яіїєґ]*$/,
  /^жид(ы|и|ов[а-яіїєґ]*)?$/,
  /^ниггер[а-яіїєґ]*$/,
  /^черножоп[а-яіїєґ]*$/,
];
const LIKE: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "@": "a", $: "s" };

function bad(word: string): boolean {
  const w = word.toLowerCase().replace(/ё/g, "е");
  if (BAD.some((r) => r.test(w))) return true;
  // sh1t, @sshole: only words that also have letters.
  return /[a-z]/.test(w) && /[01345@$]/.test(w) && BAD.some((r) => r.test(w.replace(/[01345@$]/g, (c) => LIKE[c])));
}

/** Offensive words become "f•••". */
export function clean(text: string): string {
  return text.replace(/[\p{L}\p{N}@$]+/gu, (w) => (bad(w) ? [...w][0] + "•••" : w));
}

/** What goes into a report. No addresses: they say nothing to the developer. */
export function reportText(version: string, name: string, at: number | null, what: string | null): string {
  return [
    `ExoIPtools ${version}, LAN Chat: report`,
    `Person: ${name}`,
    at ? `Time: ${new Date(at).toISOString()}` : null,
    what ? `Content: ${what.length > 1000 ? what.slice(0, 1000) + "…" : what}` : null,
    "What is wrong: ",
  ]
    .filter((l) => l !== null)
    .join("\n");
}
