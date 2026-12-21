"use client";

import { useEffect } from "react";

let started = false;

/**
 * Starts Superlog browser error capture once, before the app is used.
 *
 * The package is optional: it is only loaded when an ingest key is configured,
 * and a host without the package keeps working. A static import here broke the
 * production build on hosts that do not install it.
 */
async function start() {
  try {
    // @ts-ignore optional analytics package, present only where it is configured
    const mod = await import(/* webpackIgnore: true */ "@superlog/browser");
    if (typeof mod?.init === "function") mod.init();
  } catch {
    /* optional dependency is not installed */
  }
}

export function SuperlogClient() {
  useEffect(() => {
    if (started) return;
    const ingestKey = process.env.NEXT_PUBLIC_SUPERLOG_INGEST_KEY;
    if (!ingestKey) return;
    started = true;
    void start();
  }, []);
  return null;
}
