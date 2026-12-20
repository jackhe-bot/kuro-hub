"use client";

import { watchPageLanguage } from "@/components/gelatin/styles/page-language";
import { pageLocale } from "@ui-sdk/core";
import { createContext, type RefObject, use, useSyncExternalStore } from "react";

type PageLocaleOptions = {
  ref?: RefObject<Element | null>;
  fallback?: string;
};

export const PageLocaleContext = createContext<string | undefined>(undefined);

function subscribe(onChange: () => void) {
  return watchPageLanguage(document, onChange);
}

export function usePageLocale(
  locale: string | undefined,
  options: PageLocaleOptions & { fallback: string },
): string;
export function usePageLocale(locale?: string, options?: PageLocaleOptions): string | undefined;
export function usePageLocale(
  locale?: string,
  { ref, fallback }: PageLocaleOptions = {},
): string | undefined {
  const rendered = use(PageLocaleContext) ?? fallback;
  const read = () => {
    return pageLocale(ref?.current ?? undefined) ?? fallback;
  };
  const readServer = () => {
    return rendered;
  };
  const page = useSyncExternalStore(subscribe, read, readServer);
  return locale ?? page;
}
