import { RefObject, useEffect } from "react";
import { MOBILE } from "./api";

/** Where a swipe that opens the menu may start. Wider than the very edge: Android keeps that for its Back gesture. */
const EDGE = 80;

/** Whether the touched element uses sideways swipes itself: a map, a slider, or something scrolled to the right. */
function takesSwipes(t: EventTarget | null): boolean {
  // The coverage map: a finger there draws rooms and moves points.
  if (t instanceof Element && t.closest(".cov-plan")) return true;
  for (let el = t as HTMLElement | null; el && el !== document.body; el = el.parentElement) {
    if (el.matches(".leaflet-container, input[type=range]") || el.scrollLeft > 0) return true;
  }
  return false;
}

/** Phones: the menu follows the finger. Swipe right from the left side opens it, swipe left closes it. */
export function useDrawer(menu: RefObject<HTMLElement | null>, open: boolean, setOpen: (v: boolean) => void) {
  // Android's Back closes the menu first.
  useEffect(() => {
    (window as { ExoScreen?: { menu?(open: boolean): void } }).ExoScreen?.menu?.(open);
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener("exotools:back", close);
    return () => window.removeEventListener("exotools:back", close);
  }, [open, setOpen]);

  useEffect(() => {
    if (!MOBILE) return;
    let from: { x: number; y: number; at: number } | null = null;
    let dragging = false;
    let dx = 0;
    const place = (shift: number | null) => {
      const el = menu.current;
      if (!el) return;
      el.classList.toggle("dragging", shift !== null);
      el.style.left = shift === null ? "" : `${shift}px`;
    };
    const reset = () => {
      if (dragging) place(null);
      from = null;
      dragging = false;
    };
    const start = (e: TouchEvent) => {
      reset();
      const p = e.touches[0];
      if (e.touches.length > 1 || window.innerWidth > 700) return;
      if (open ? document.querySelector('.upd-panel[role="dialog"]') : p.clientX > EDGE || takesSwipes(e.target)) return;
      from = { x: p.clientX, y: p.clientY, at: e.timeStamp };
    };
    const move = (e: TouchEvent) => {
      if (!from || !menu.current) return;
      if (e.touches.length > 1) return reset();
      dx = e.touches[0].clientX - from.x;
      const dy = e.touches[0].clientY - from.y;
      if (!dragging) {
        if (Math.hypot(dx, dy) < 10) return;
        // Up, down or the wrong way: leave it to scrolling.
        if (Math.abs(dx) < Math.abs(dy) * 1.2 || dx > 0 === open) return reset();
        dragging = true;
        menu.current.classList.add("dragging"); // shown, so that it has a width
      }
      if (e.cancelable) e.preventDefault();
      const w = menu.current.offsetWidth;
      place(open ? Math.min(0, Math.max(-w, dx)) : Math.min(0, dx - w));
    };
    const end = (e: TouchEvent) => {
      if (from && dragging && menu.current) {
        const toward = open ? -dx : dx;
        const speed = toward / Math.max(1, e.timeStamp - from.at); // px per ms
        if (toward > menu.current.offsetWidth * 0.35 || (toward > 30 && speed > 0.4)) setOpen(!open);
      }
      reset();
    };
    window.addEventListener("touchstart", start, { passive: true });
    window.addEventListener("touchmove", move, { passive: false });
    window.addEventListener("touchend", end);
    window.addEventListener("touchcancel", reset);
    return () => {
      reset();
      window.removeEventListener("touchstart", start);
      window.removeEventListener("touchmove", move);
      window.removeEventListener("touchend", end);
      window.removeEventListener("touchcancel", reset);
    };
  }, [menu, open, setOpen]);
}
