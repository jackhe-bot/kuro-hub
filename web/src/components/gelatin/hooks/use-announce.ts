"use client";

import { announce, type AnnouncePriority, prepareAnnouncements } from "@ui-sdk/core";
import { useEffect, useEffectEvent, useRef } from "react";

type AnnounceOptions = Readonly<{
  priority?: AnnouncePriority;
  read?: () => string | undefined;
  doc?: () => Document | null | undefined;
}>;

export function useAnnounce(
  text: string | undefined,
  { priority, read, doc }: AnnounceOptions = {},
) {
  const spoken = useRef(text);
  const speak = useEffectEvent((changed: boolean) => {
    const own = doc?.() ?? document;
    prepareAnnouncements(own);
    if (!changed || text === undefined || text === "") {
      return;
    }
    const said = read === undefined ? text : read();
    if (said !== undefined && said !== "") {
      announce(said, { priority, doc: own });
    }
  });
  useEffect(() => {
    const changed = text !== spoken.current;
    spoken.current = text;
    speak(changed);
  }, [text]);
}
