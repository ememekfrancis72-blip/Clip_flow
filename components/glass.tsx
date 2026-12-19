"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cx } from "./ui";

export type GlassSelectOption = {
  value: string;
  label: string;
  description?: string;
  icon?: ReactNode;
  disabled?: boolean;
};

export type GlassMenuItem = {
  key: string | number;
  label: ReactNode;
  icon?: ReactNode;
  onSelect?: () => void;
  disabled?: boolean;
  selected?: boolean;
};

const CLOSE_ANIMATION_MS = 200;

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

  return { open, closing, toggle, close };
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
  const rootRef = useRef<HTMLSpanElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);

  const selectedIndex = options.findIndex((option) => option.value === value);
  const activeIndex = selectedIndex >= 0 ? selectedIndex : 0;

  // Close on outside pointer down.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) close();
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
    if (buttons[highlighted]) buttons[highlighted].focus();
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
    <span ref={rootRef} className="relative inline-block">
      <button
        type="button"
        id={id}
        className={cx("glass-trigger", className)}
        onClick={toggle}
        onKeyDown={onTriggerKeyDown}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
      >
        <span className="truncate">{selectedLabel}</span>
        <ChevronDown size={14} className="shrink-0" aria-hidden />
      </button>
      {(open || closing) && (
        <div
          ref={popupRef}
          role="listbox"
          tabIndex={-1}
          aria-label={ariaLabel}
          className={cx("glass-surface", "glass-select-popup", align === "end" && "glass-menu-end")}
          onKeyDown={onPopupKeyDown}
        >
          {options.map((option, index) => {
            const isSelected = option.value === value;
            const rich = !!(option.description || option.icon);
            return (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                aria-disabled={option.disabled}
                tabIndex={index === highlighted ? 0 : -1}
                className={cx("glass-option", rich && "items-start")}
                onClick={() => selectOption(option)}
                onMouseEnter={() => setHighlighted(index)}
              >
                {rich ? (
                  <>
                    <span
                      aria-hidden
                      className={cx(
                        "mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border",
                        isSelected
                          ? "border-violet-soft bg-violet-soft/30"
                          : "border-white/25 bg-white/5"
                      )}
                    >
                      {isSelected && <span className="h-2 w-2 rounded-full bg-violet-soft" />}
                    </span>
                    {option.icon && <span className="shrink-0 text-base leading-none" aria-hidden>{option.icon}</span>}
                    <span className="min-w-0 flex-1">
                      <span className="block font-medium">{option.label}</span>
                      {option.description && (
                        <span className="block text-xs text-muted leading-snug">{option.description}</span>
                      )}
                    </span>
                  </>
                ) : (
                  option.label
                )}
              </button>
            );
          })}
        </div>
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
  const rootRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // Close on outside pointer down.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) close();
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
    if (buttons[highlighted]) buttons[highlighted].focus();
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
    <span ref={rootRef} className="relative inline-block">
      {trigger ?? (
        <button
          type="button"
          className="glass-trigger"
          onClick={toggle}
          aria-haspopup="menu"
          aria-expanded={open}
        >
          <span className="truncate">{firstLabel}</span>
          <ChevronDown size={14} className="shrink-0" aria-hidden />
        </button>
      )}
      {(open || closing) && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={ariaLabel}
          className={cx("glass-surface", "glass-menu", align === "end" && "glass-menu-end", className)}
          onKeyDown={onMenuKeyDown}
        >
          {items.map((item, index) => (
            <button
              key={item.key}
              type="button"
              role="menuitem"
              aria-disabled={item.disabled}
              aria-selected={item.selected}
              tabIndex={index === highlighted ? 0 : -1}
              className={cx("glass-option")}
              onClick={() => runItem(item)}
              onMouseEnter={() => setHighlighted(index)}
            >
              {item.icon}
              <span className="truncate">{item.label}</span>
            </button>
          ))}
        </div>
      )}
    </span>
  );
}
