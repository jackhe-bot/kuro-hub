"use client";

import { PopoverContent } from "@/components/gelatin/popover/popover-content";
import { PopoverHeader } from "@/components/gelatin/popover/popover-header";
import { PopoverTitle } from "@/components/gelatin/popover/popover-title";
import type { ComponentProps } from "react";

import { useAvatarGroupPopover } from "./avatar-context";

type AvatarGroupPopoverContentProps = ComponentProps<typeof PopoverContent>;

export function AvatarGroupPopoverContent({ children, ...props }: AvatarGroupPopoverContentProps) {
  const name = useAvatarGroupPopover("AvatarGroupPopoverContent");
  return (
    <PopoverContent {...props}>
      {(state) => {
        return (
          <>
            <PopoverHeader>
              <PopoverTitle>{name}</PopoverTitle>
            </PopoverHeader>
            {typeof children === "function" ? children(state) : children}
          </>
        );
      }}
    </PopoverContent>
  );
}
