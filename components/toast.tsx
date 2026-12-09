"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

type Toast = { id: number; title: string; description?: string; tone: "success" | "error" | "info" };
type ToastInput = { title: string; description?: string; tone?: Toast["tone"] };

const ToastContext = createContext<{ push: (toast: ToastInput) => void }>({ push: () => {} });

export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const timers = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  useEffect(() => {
    const active = timers.current;
    return () => {
      active.forEach((id) => clearTimeout(id));
      active.clear();
    };
  }, []);

  const push = useCallback((input: ToastInput) => {
    const id = Date.now() + Math.random();
    setToasts((prev) => [...prev.slice(-3), { id, tone: input.tone ?? "info", title: input.title, description: input.description }]);
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 5200);
    timers.current.add(timer);
  }, []);

  const value = useMemo(() => ({ push }), [push]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[100] flex flex-col items-center gap-2 px-4 sm:bottom-6 sm:right-6 sm:left-auto sm:items-end">
        {toasts.map((toast) => (
          <div
            key={toast.id}
            role="status"
            className="pointer-events-auto w-full max-w-sm animate-fade-up rounded-xl border p-4 shadow-2xl backdrop-blur-md"
            style={{
              background: "var(--toast-bg)",
              borderColor:
                toast.tone === "success"
                  ? "color-mix(in oklab, var(--success) 40%, transparent)"
                  : toast.tone === "error"
                    ? "color-mix(in oklab, var(--danger) 40%, transparent)"
                    : "var(--toast-border)",
            }}
          >
            <p className="text-sm font-semibold text-mist">{toast.title}</p>
            {toast.description && <p className="mt-0.5 text-xs leading-relaxed text-muted">{toast.description}</p>}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
