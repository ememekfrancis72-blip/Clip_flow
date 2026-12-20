"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** Opening pop-out length. Keep in step with the CSS menu timing. */
export const MENU_OPEN_MS = 260;
/** Reverse pop-out length. The panel stays mounted until it ends. */
export const MENU_CLOSE_MS = 180;

export type MenuPresence = {
  /** True while the panel is on screen, including during its close animation. */
  open: boolean;
  /** True while the reverse (close) animation runs. */
  closing: boolean;
  show: () => void;
  hide: () => void;
  toggle: () => void;
};

/**
 * Exit presence for menus and popovers. A menu stays mounted while it plays
 * its reverse animation, then unmounts. Re-opening during the close animation
 * cancels the exit, so rapid taps never leave a stuck or double menu.
 */
export function useMenuPresence(exitMs: number = MENU_CLOSE_MS): MenuPresence {
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const openRef = useRef(false);
  const closingRef = useRef(false);
  const timer = useRef<number | undefined>(undefined);

  const clearTimer = useCallback(() => {
    if (timer.current !== undefined) {
      window.clearTimeout(timer.current);
      timer.current = undefined;
    }
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  const show = useCallback(() => {
    clearTimer();
    openRef.current = true;
    closingRef.current = false;
    setClosing(false);
    setOpen(true);
  }, [clearTimer]);

  const hide = useCallback(() => {
    if (!openRef.current || closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    clearTimer();
    timer.current = window.setTimeout(() => {
      timer.current = undefined;
      openRef.current = false;
      closingRef.current = false;
      setOpen(false);
      setClosing(false);
    }, exitMs);
  }, [clearTimer, exitMs]);

  const toggle = useCallback(() => {
    if (openRef.current && !closingRef.current) hide();
    else show();
  }, [hide, show]);

  return { open, closing, show, hide, toggle };
}
