"use client";

import { type PartProps, usePart } from "@ui-sdk/react/primitive";

import { spoiler } from "./spoiler-primitive";

type SpoilerBodyProps = PartProps<"div">;

export function SpoilerBody(props: SpoilerBodyProps) {
  return usePart(spoiler, "body", {}, props, "div");
}
