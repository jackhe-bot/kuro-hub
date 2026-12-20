"use client";

import { ScrollerControl, type ScrollerControlProps } from "./scroller-control";

type ScrollerNextProps = Omit<ScrollerControlProps, "side">;

export function ScrollerNext(props: ScrollerNextProps) {
  return <ScrollerControl side="end" {...props} />;
}
