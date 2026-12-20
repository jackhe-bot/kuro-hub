"use client";

import { createContext, use } from "react";

import type { AvatarRounded, AvatarSize } from "./avatar-variants";

export const AvatarGroupContext = createContext<Readonly<{
  size: AvatarSize;
  rounded: AvatarRounded;
}> | null>(null);

export const AvatarStyleContext = createContext<
  Readonly<{ size: AvatarSize; rounded: AvatarRounded; inset: boolean }>
>({ size: "default", rounded: "full", inset: false });

export const AvatarGroupPopoverContext = createContext<string | null>(null);

export function useAvatarGroupPopover(part: string): string {
  const name = use(AvatarGroupPopoverContext);
  if (name === null) {
    throw new Error(`${part} must be inside an AvatarGroupPopover.`);
  }
  return name;
}
