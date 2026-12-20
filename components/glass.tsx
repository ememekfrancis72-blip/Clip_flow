"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { Check, ChevronDown } from "lucide-react";
import { cx } from "./ui";
import { FloatingMenu } from "./floating-menu";

export type GlassSelectOption = {
  value: string;
  label: string;
  /**
   * Only for a critical warning or an important decision. Ordinary feature
   * explanations do not belong inside a menu.
   */
  description?: string;
  icon?: ReactNode;
  /** Short status pill on the right edge, for example "Soon". */
  badge?: string;
  disabled?: boolean;
};

export type GlassMenuItem = {
  key: string | number;
  label: ReactNode;
  icon?: ReactNode;
  badge?: string;
  onSelect?: () => void;
  disabled?: boolean;
  selected?: boolean;
};

const CLOSE_ANIMATION_MS = 200;

/** Widest a menu may get, so long labels stay readable on desktop. */
const MENU_MAX_WIDTH = 360;
/** Narrowest a menu may get, so labels do not wrap in a narrow column. */
const MENU_MIN_WIDTH = 248;
const MENU_MAX_HEIGHT = 340;

function useGlassMenuState() {
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const close = useCallback(() => {
    if (!open || closing) return;
    setClosing(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setOpen(false);
      setClosing(false);
    }, CLOSE_ANIMATION_MS);
  }, [open, closing]);

  const toggle = useCallback(() => {
    if (open) close();
    else setOpen(true);
  }, [open, close]);

  // A menu that unmounts mid-animation must not leave a timer behind.
  useEffect(() => () => window.clearTimeout(timer.current), []);

  return { open, closing, toggle, close };
}

/**
 * One option row: fixed-width icon slot, the label, then an optional status
 * pill and the selection tick. Every menu in the app uses this row so the
 * options line up the same way everywhere.
 */
function OptionRow({
  icon,
  showIconSlot,
  label,
  badge,
  selected,
  disabled,
  onClick,
  onMouseEnter,
  tabIndex,
  role,
}: {
  icon?: ReactNode;
  showIconSlot: boolean;
  label: ReactNode;
  badge?: string;
  selected: boolean;
  disabled?: boolean;
  onClick: () => void;
  onMouseEnter?: () => void;
  tabIndex: number;
  role: string;
}) {
  return (
    <button
      type="button"
      role={role}
      aria-selected={selected}
      aria-disabled={disabled}
      disabled={disabled}
      tabIndex={tabIndex}
      className="glass-option"
      onClick={onClick}
      onMouseEnter={onMouseEnter}
    >
      {showIconSlot && (
        <span className="glass-option-icon" aria-hidden>
          {icon}
        </span>
      )}
      <span className="glass-option-label">{label}</span>
      {badge && <span className="glass-option-badge">{badge}</span>}
      <span className="glass-option-check" aria-hidden>
        {selected && <Check size={14} strokeWidth={2.5} />}
      </span>
    </button>
  );
}

export function GlassSelect({
  value,
  options,
  onChange,
  placeholder,
  disabled = false,
  align = "start",
  className,
  "aria-label": ariaLabel,
  id,
}: {
  value: string;
  options: GlassSelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  align?: "start" | "end";
  className?: string;
  "aria-label"?: string;
  id?: string;
}) {
  const { open, closing, toggle, close } = useGlassMenuState();
  const [highlighted, setHighlighted] = useState(0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);

  const selectedIndex = options.findIndex((option) => option.value === value);
  const activeIndex = selectedIndex >= 0 ? selectedIndex : 0;
  const showIconSlot = options.some((option) => Boolean(option.icon));

  // Close on outside pointer down. The popup lives in a portal, so it is
  // checked separately from the trigger.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (triggerRef.current?.parentElement?.contains(target)) return;
      if (popupRef.current?.contains(target)) return;
      close();
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open, close]);

  // Close on Escape.
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") close();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, close]);

  // Move focus to the highlighted option when the popup opens or the highlight changes.
  useEffect(() => {
    if (!open || !popupRef.current) return;
    const buttons = popupRef.current.querySelectorAll<HTMLElement>('[role="option"]');
    if (buttons[highlighted]) buttons[highlighted].focus({ preventScroll: true });
  }, [open, highlighted]);

  function selectOption(option: GlassSelectOption) {
    if (option.disabled) return;
    onChange(option.value);
    close();
  }

  function onTriggerKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      toggle();
      setHighlighted(activeIndex);
    }
  }

  function onPopupKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (options.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlighted((index) => (index + 1) % options.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlighted((index) => (index - 1 + options.length) % options.length);
    } else if (event.key === "Home") {
      event.preventDefault();
      setHighlighted(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setHighlighted(options.length - 1);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const option = options[highlighted];
      if (option && !option.disabled) selectOption(option);
    }
  }

  const selectedLabel = options.find((option) => option.value === value)?.label ?? placeholder ?? "";

  return (
    <span className="relative inline-block w-full">
      <button
        ref={triggerRef}
        type="button"
        id={id}
        className={cx("glass-trigger", "w-full", className)}
        onClick={toggle}
        onKeyDown={onTriggerKeyDown}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
      >
        <span className="glass-trigger-label">{selectedLabel}</span>
        <ChevronDown size={14} className="shrink-0" aria-hidden />
      </button>
      {(open || closing) && (
        <FloatingMenu
          reference={triggerRef}
          placement="bottom"
          align={align}
          maxWidth={MENU_MAX_WIDTH}
          maxHeight={MENU_MAX_HEIGHT}
          minWidth={MENU_MIN_WIDTH}
          overflow="hidden"
          zIndex={80}
        >
          <div
            ref={popupRef}
            role="listbox"
            tabIndex={-1}
            aria-label={ariaLabel}
            className={cx("glass-surface", "glass-popover", closing && "closing")}
            onKeyDown={onPopupKeyDown}
          >
            {options.map((option, index) => {
              const isSelected = option.value === value;
              return (
                <OptionRow
                  key={option.value}
                  role="option"
                  icon={option.icon}
                  showIconSlot={showIconSlot}
                  label={option.label}
                  badge={option.badge}
                  selected={isSelected}
                  disabled={option.disabled}
                  tabIndex={index === highlighted ? 0 : -1}
                  onClick={() => selectOption(option)}
                  onMouseEnter={() => setHighlighted(index)}
                />
              );
            })}
            {options.length === 0 && <p className="px-2 py-2 text-xs text-muted">No options</p>}
          </div>
        </FloatingMenu>
      )}
    </span>
  );
}

export function GlassMenu({
  items,
  trigger,
  align = "start",
  className,
  "aria-label": ariaLabel,
}: {
  items: GlassMenuItem[];
  trigger?: ReactNode;
  align?: "start" | "end";
  className?: string;
  "aria-label"?: string;
}) {
  const { open, closing, toggle, close } = useGlassMenuState();
  const [highlighted, setHighlighted] = useState(0);
  const triggerRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const showIconSlot = items.some((item) => Boolean(item.icon));

  // Close on outside pointer down, ignoring the portalled menu itself.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (triggerRef.current?.parentElement?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      close();
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open, close]);

  // Close on Escape.
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") close();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, close]);

  // Move focus to the highlighted item when the menu opens or the highlight changes.
  useEffect(() => {
    if (!open || !menuRef.current) return;
    const buttons = menuRef.current.querySelectorAll<HTMLElement>('[role="menuitem"]');
    if (buttons[highlighted]) buttons[highlighted].focus({ preventScroll: true });
  }, [open, highlighted]);

  function runItem(item: GlassMenuItem) {
    if (item.disabled) return;
    close();
    item.onSelect?.();
  }

  function onMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (items.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setHighlighted((index) => (index + 1) % items.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setHighlighted((index) => (index - 1 + items.length) % items.length);
    } else if (event.key === "Home") {
      event.preventDefault();
      setHighlighted(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setHighlighted(items.length - 1);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const item = items[highlighted];
      if (item && !item.disabled) runItem(item);
    }
  }

  const firstLabel = items[0]?.label;

  return (
    // The reference for the menu is the wrapper, so a caller-supplied trigger
    // works as well as the built-in button.
    <span ref={triggerRef} className="relative inline-block">
      {trigger ?? (
        <button
          type="button"
          className="glass-trigger"
          onClick={toggle}
          aria-haspopup="menu"
          aria-expanded={open}
        >
          <span className="glass-trigger-label">{firstLabel}</span>
          <ChevronDown size={14} className="shrink-0" aria-hidden />
        </button>
      )}
      {(open || closing) && (
        <FloatingMenu
          reference={triggerRef}
          placement="bottom"
          align={align}
          maxWidth={MENU_MAX_WIDTH}
          maxHeight={MENU_MAX_HEIGHT}
          minWidth={MENU_MIN_WIDTH}
          overflow="hidden"
          zIndex={80}
        >
          <div
            ref={menuRef}
            role="menu"
            aria-label={ariaLabel}
            className={cx("glass-surface", "glass-popover", closing && "closing", className)}
            onKeyDown={onMenuKeyDown}
          >
            {items.map((item, index) => (
              <OptionRow
                key={item.key}
                role="menuitem"
                icon={item.icon}
                showIconSlot={showIconSlot}
                label={item.label}
                badge={item.badge}
                selected={Boolean(item.selected)}
                disabled={item.disabled}
                tabIndex={index === highlighted ? 0 : -1}
                onClick={() => runItem(item)}
                onMouseEnter={() => setHighlighted(index)}
              />
            ))}
          </div>
        </FloatingMenu>
      )}
    </span>
  );
}
