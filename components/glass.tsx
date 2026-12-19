"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import {
  useFloating,
  offset,
  flip,
  shift,
  size,
  autoUpdate,
  FloatingPortal,
  useDismiss,
  useInteractions,
} from "@floating-ui/react";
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

  return { open, closing, toggle, close, setOpen };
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
  const { open, closing, toggle, close, setOpen } = useGlassMenuState();
  const [highlighted, setHighlighted] = useState(0);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const selectedIndex = options.findIndex((option) => option.value === value);
  const activeIndex = selectedIndex >= 0 ? selectedIndex : 0;

  const { refs, floatingStyles, context } = useFloating({
    open: open || closing,
    onOpenChange: (next) => {
      if (!next) close();
      else setOpen(true);
    },
    strategy: "fixed",
    placement: align === "end" ? "bottom-end" : "bottom-start",
    middleware: [
      offset(6),
      flip({ fallbackAxisSideDirection: "start", padding: 8 }),
      shift({ padding: 8 }),
      size({
        padding: 8,
        apply({ availableWidth, availableHeight, elements }) {
          Object.assign(elements.floating.style, {
            maxWidth: `${Math.max(160, availableWidth)}px`,
            maxHeight: `${Math.max(120, availableHeight)}px`,
          });
        },
      }),
    ],
    whileElementsMounted: autoUpdate,
  });

  const dismiss = useDismiss(context, { outsidePress: true, escapeKey: true });
  const { getReferenceProps, getFloatingProps } = useInteractions([dismiss]);

  // Move focus to highlighted option when popup opens or highlight changes.
  useEffect(() => {
    if (!open) return;
    const node = refs.floating.current;
    if (!node) return;
    const buttons = node.querySelectorAll<HTMLElement>('[role="option"]');
    if (buttons[highlighted]) buttons[highlighted].focus();
  }, [open, highlighted, refs.floating]);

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
    <>
      <button
        type="button"
        ref={(node) => {
          triggerRef.current = node;
          refs.setReference(node);
        }}
        id={id}
        className={cx("glass-trigger", className)}
        onClick={() => {
          if (disabled) return;
          toggle();
          setHighlighted(activeIndex);
        }}
        onKeyDown={onTriggerKeyDown}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        {...getReferenceProps()}
      >
        <span className="truncate">{selectedLabel}</span>
        <ChevronDown size={14} className="shrink-0" aria-hidden />
      </button>
      {(open || closing) && (
        <FloatingPortal>
          <div
            ref={refs.setFloating}
            role="listbox"
            tabIndex={-1}
            aria-label={ariaLabel}
            style={floatingStyles}
            className={cx("glass-surface", "glass-select-popup", closing && "closing")}
            onKeyDown={onPopupKeyDown}
            {...getFloatingProps()}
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
                          isSelected ? "border-violet-soft bg-violet-soft/30" : "border-white/25 bg-white/5"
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
        </FloatingPortal>
      )}
    </>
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
  const { open, closing, toggle, close, setOpen } = useGlassMenuState();
  const [highlighted, setHighlighted] = useState(0);
  const triggerRef = useRef<HTMLSpanElement | null>(null);

  const { refs, floatingStyles, context } = useFloating({
    open: open || closing,
    onOpenChange: (next) => {
      if (!next) close();
      else setOpen(true);
    },
    strategy: "fixed",
    placement: align === "end" ? "bottom-end" : "bottom-start",
    middleware: [
      offset(6),
      flip({ padding: 8 }),
      shift({ padding: 8 }),
      size({
        padding: 8,
        apply({ availableWidth, availableHeight, elements }) {
          Object.assign(elements.floating.style, {
            maxWidth: `${Math.max(160, availableWidth)}px`,
            maxHeight: `${Math.max(120, availableHeight)}px`,
          });
        },
      }),
    ],
    whileElementsMounted: autoUpdate,
  });

  const dismiss = useDismiss(context, { outsidePress: true, escapeKey: true });
  const { getReferenceProps, getFloatingProps } = useInteractions([dismiss]);

  useEffect(() => {
    if (!open) return;
    const node = refs.floating.current;
    if (!node) return;
    const buttons = node.querySelectorAll<HTMLElement>('[role="menuitem"]');
    if (buttons[highlighted]) buttons[highlighted].focus();
  }, [open, highlighted, refs.floating]);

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

  return (
    <span
      ref={(node) => {
        triggerRef.current = node;
        refs.setReference(node);
      }}
      className="relative inline-block"
    >
      <span onClick={() => { if (open) close(); else { setOpen(true); setHighlighted(0); } }} {...getReferenceProps()}>
        {trigger ?? (
          <button type="button" className="glass-trigger" aria-haspopup="menu" aria-expanded={open}>
            <span className="truncate">{items[0]?.label}</span>
            <ChevronDown size={14} className="shrink-0" aria-hidden />
          </button>
        )}
      </span>
      {(open || closing) && (
        <FloatingPortal>
          <div
            ref={refs.setFloating}
            role="menu"
            aria-label={ariaLabel}
            style={floatingStyles}
            className={cx("glass-surface", "glass-menu", closing && "closing", className)}
            onKeyDown={onMenuKeyDown}
            {...getFloatingProps()}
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
        </FloatingPortal>
      )}
    </span>
  );
}
