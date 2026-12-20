"use client";

import { ScrollerControl, type ScrollerControlProps } from "./scroller-control";

type ScrollerPreviousProps = Omit<ScrollerControlProps, "side">;

export function ScrollerPrevious(props: ScrollerPreviousProps) {
  return <ScrollerControl side="start" {...props} />;
}
