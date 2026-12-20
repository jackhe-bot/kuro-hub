"use client";

import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { AvatarFallback as AvatarFallbackPrimitive } from "@ui-sdk/react/avatar";
import { type ComponentProps, use } from "react";

import { AvatarStyleContext } from "./avatar-context";
import { avatarVariants } from "./avatar-variants";

type AvatarFallbackProps = ComponentProps<typeof AvatarFallbackPrimitive>;

export function AvatarFallback({ className, ...props }: AvatarFallbackProps) {
  const style = use(AvatarStyleContext);
  return (
    <AvatarFallbackPrimitive
      className={(state) => {
        return avatarVariants(style).fallback({
          className: [
            "data-[loading-status=loading]:animate-avatar-fallback-wait",
            resolveClassName(className, state),
          ],
        });
      }}
      {...props}
    />
  );
}
