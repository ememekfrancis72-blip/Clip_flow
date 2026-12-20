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
  /** Menus at least this wide, so option labels never get squeezed. */
  minWidth?: number;
  /**
   * "auto" lets the wrapper scroll. "hidden" clips the wrapper and expects the
   * menu panel inside it to scroll on its own (clamped by the flex layout).
   */
  overflow?: "auto" | "hidden";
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
  minWidth = 0,
  overflow = "auto",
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
        apply({ availableWidth, availableHeight, rects, elements }) {
          const menu = elements.floating;
          if (!menu) return;
          const w = typeof maxWidth === "number" ? maxWidth : (maxWidth ? Number.parseFloat(maxWidth) : 0);
          const h = typeof maxHeight === "number" ? maxHeight : (maxHeight ? Number.parseFloat(maxHeight) : 0);
          const availW = Math.max(0, availableWidth);
          const availH = Math.max(0, availableHeight);
          // Never narrower than the trigger, and never narrower than the
          // comfortable minimum width for a label.
          const wanted = Math.max(rects.reference.width, minWidth);
          Object.assign(menu.style, {
            minWidth: `${Math.min(wanted, availW)}px`,
            maxWidth: w ? `${Math.min(w, availW)}px` : `${availW}px`,
            maxHeight: h ? `${Math.min(h, availH)}px` : `${availH}px`,
            overflow,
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
  minWidth = 0,
  overflow = "auto",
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
  minWidth?: number;
  overflow?: "auto" | "hidden";
  zIndex?: number;
  className?: string;
  children?: ReactNode;
  style?: React.CSSProperties;
  menuRef?: RefObject<HTMLElement | null>;
}) {
  const { refs, floatingStyles, placement: finalPlacement } = useFloatingMenu({
    placement,
    align,
    offsetPx,
    padding,
    maxWidth,
    maxHeight,
    minWidth,
    overflow,
  });

  // The menu can flip or shift while it is open. The final side decides which
  // way the panel pops out, so the animation always matches the real position.
  const side = finalPlacement.split("-")[0];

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
      (menuRef as { current: HTMLElement | null }).current = node;
    }
  };

  const box: React.CSSProperties = {
    position: "fixed",
    ...floatingStyles,
    zIndex,
    // The menu is a normal-flow child of this box, so the box always has the
    // menu's real size. flip/shift/size need that size to keep it on screen.
    // A column flex layout lets a scrolling panel inside the box take the
    // remaining height instead of growing past the max height.
    display: "flex",
    flexDirection: "column",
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
      data-side={side}
    >
      {menu ?? children}
    </div>,
    document.body,
  );
}
