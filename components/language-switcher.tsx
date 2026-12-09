"use client";

import { LocaleSwitcher } from "@weglot/translate-react/react";
import { apiLocales, sourceLocale } from "@weglot/translate-react/virtual/config";

const name = (code: string) => {
  try {
    return new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
};

export function LanguageSwitcher() {
  const codes = Object.keys(apiLocales);
  return codes.length ? (
    <LocaleSwitcher locales={[sourceLocale, ...codes].map((code) => ({ code, label: name(code) }))} />
  ) : null;
}
