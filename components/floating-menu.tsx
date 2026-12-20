"use client";

import { useEffect, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  useFloating,
  autoUpdate,
  offset,
  flip,
  shift,
  size,
  type UseFloatingReturn,
  type UseFloatingOptions,
  type ReferenceType,
  type Placement,
} from "@floating-ui/react-dom";

export type FloatingMenuOptions = Omit<UseFloatingOptions, "placement"> & {
  placement?: "bottom" | "top" | "left" | "right";
  align?: "start" | "end";
  offsetPx?: number;
  padding?: number;
  maxWidth?: number | string;
  maxHeight?: number | string;
};

/**
 * Position a floating menu relative to a reference trigger element using
 * Floating UI middleware (flip, shift, size, offset). The menu is rendered
 * in a React portal so parent overflow rules cannot clip it.
 */
export function useFloatingMenu({
  placement = "bottom",
  align = "start",
  offsetPx = 6,
  padding = 8,
  maxWidth = 320,
  maxHeight = 320,
  ...rest
}: FloatingMenuOptions = {}): UseFloatingReturn<ReferenceType> {
  // Floating UI needs the full "side-alignment" placement, otherwise every
  // menu falls back to start alignment and can run off the right edge.
  const computedPlacement = `${placement}-${align}` as Placement;
  return useFloating({
    placement: computedPlacement,
    strategy: "fixed",
    open: true,
    middleware: [
      offset(offsetPx),
      flip({ padding, fallbackPlacements: [`top-${align}`, `bottom-${align}`] as Placement[] }),
      shift({ padding }),
      size({
        padding,
        apply({ availableWidth, availableHeight, elements }) {
          const menu = elements.floating;
          if (!menu) return;
          const w = typeof maxWidth === "number" ? maxWidth : (maxWidth ? Number.parseFloat(maxWidth) : 0);
          const h = typeof maxHeight === "number" ? maxHeight : (maxHeight ? Number.parseFloat(maxHeight) : 0);
          const availW = Math.max(0, availableWidth);
          const availH = Math.max(0, availableHeight);
          Object.assign(menu.style, {
            maxWidth: w ? `${Math.min(w, availW)}px` : `${availW}px`,
            maxHeight: h ? `${Math.min(h, availH)}px` : `${availH}px`,
            overflow: "auto",
            boxSizing: "border-box",
          });
        },
      }),
    ],
    whileElementsMounted: (reference, floating, update) => {
      const cleanup = autoUpdate(reference, floating, update);
      return cleanup;
    },
    ...rest,
  });
}

/**
 * Render a floating menu in a React portal under the document body, with
 * the styles computed by useFloatingMenu. The menu re-renders its position
 * whenever the reference element or viewport changes (via autoUpdate).
 *
 * When `menuRef` is supplied, the portal container element is exposed through
 * it so callers that currently compute their own manual position (e.g. the
 * file-manager context menu) can still read back the menu's bounding rect.
 */
export function FloatingMenu({
  reference,
  menu,
  placement = "bottom",
  align = "start",
  offsetPx = 6,
  padding = 8,
  maxWidth = 320,
  maxHeight = 320,
  zIndex = 70,
  className,
  children,
  style,
  menuRef,
}: {
  reference: React.RefObject<HTMLElement | null>;
  menu?: ReactNode;
  placement?: "bottom" | "top" | "left" | "right";
  align?: "start" | "end";
  offsetPx?: number;
  padding?: number;
  maxWidth?: number | string;
  maxHeight?: number | string;
  zIndex?: number;
  className?: string;
  children?: ReactNode;
  style?: React.CSSProperties;
  menuRef?: RefObject<HTMLElement | null>;
}) {
  const { refs, floatingStyles } = useFloatingMenu({
    placement,
    align,
    offsetPx,
    padding,
    maxWidth,
    maxHeight,
  });

  // Wire the caller's ref into Floating UI's reference so positioning
  // tracks the actual trigger element the menu is anchored to.
  useEffect(() => {
    if (reference.current) refs.setReference(reference.current);
    return () => refs.setReference(null);
  }, [refs, reference]);

  // Sync the floating element ref so the middleware can measure it.
  const setMenuRef = (node: HTMLElement | null) => {
    refs.setFloating(node);
    if (menuRef && typeof (menuRef as { current: HTMLElement | null }).current !== "undefined") {
      // eslint-disable-next-line react-hooks/exhaustive-deps
      (menuRef as { current: HTMLElement | null }).current = node;
    }
  };

  const box: React.CSSProperties = {
    position: "fixed",
    ...floatingStyles,
    zIndex,
    // The menu is a normal-flow child of this box, so the box always has the
    // menu's real size. flip/shift/size need that size to keep it on screen.
    display: "block",
    ...(style ?? {}),
  };

  if (!menu && !children) return null;
  // Portals need a browser document; menus only open on a click, so this is
  // always available by the time the menu renders.
  if (typeof document === "undefined") return null;

  // Portal the menu to the body so overflow containers cannot clip it and the
  // fixed position stays relative to the visible viewport.
  return createPortal(
    <div
      ref={setMenuRef}
      className={className}
      style={box}
    >
      {menu ?? children}
    </div>,
    document.body,
  );
}
