/** Counts the starts of the app, to ask for support at every tenth one. */
export const EVERY = 10;
const KEY = "exotools.launches";
const NEVER = "never";

/** Count this start; 0 = do not ask any more, or there is no storage to count in. */
export function tick(store: Pick<Storage, "getItem" | "setItem"> = localStorage): number {
  try {
    const was = store.getItem(KEY);
    if (was === NEVER) return 0;
    const n = (Number.parseInt(was ?? "", 10) || 0) + 1;
    store.setItem(KEY, String(n));
    return n;
  } catch {
    return 0;
  }
}

export const isTurn = (launch: number) => launch > 0 && launch % EVERY === 0;

export function neverAgain(store: Pick<Storage, "setItem"> = localStorage) {
  try {
    store.setItem(KEY, NEVER);
  } catch {
    /* no storage: nothing is counted either */
  }
}
