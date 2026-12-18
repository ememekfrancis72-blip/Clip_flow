"use client";

import { useEffect } from "react";
import { init } from "@superlog/browser";

let started = false;

/** Starts Superlog browser error capture once, before the app is used. */
export function SuperlogClient() {
  useEffect(() => {
    if (started) return;
    const ingestKey = process.env.NEXT_PUBLIC_SUPERLOG_INGEST_KEY;
    if (!ingestKey) return;
    started = true;
    init({
      service: "clipflow",
      ingestKey,
      endpoint: "https://superlog.sh/api/ingest",
      environment: process.env.NODE_ENV,
    });
  }, []);
  return null;
}
