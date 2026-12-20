"use client";

import { roleWhenNamed } from "@/components/gelatin/styles/named-role";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { Avatar as AvatarPrimitive } from "@ui-sdk/react/avatar";
import { type ComponentProps, use } from "react";

import { AvatarGroupContext, AvatarStyleContext } from "./avatar-context";
import { type AvatarRounded, type AvatarSize, avatarVariants } from "./avatar-variants";

type AvatarProps = ComponentProps<typeof AvatarPrimitive> & {
  size?: AvatarSize;
  rounded?: AvatarRounded;
  inset?: boolean;
};

export function Avatar({ size, rounded, inset = false, className, ...props }: AvatarProps) {
  const group = use(AvatarGroupContext);
  const resolvedSize = size ?? group?.size ?? "default";
  const resolvedRounded = rounded ?? group?.rounded ?? "full";
  const style = { size: resolvedSize, rounded: resolvedRounded, inset };
  return (
    <AvatarStyleContext value={style}>
      <AvatarPrimitive
        data-size={resolvedSize}
        data-rounded={resolvedRounded}
        data-inset={inset ? "" : undefined}
        role={roleWhenNamed(props, "img")}
        className={(state) => {
          return avatarVariants(style).root({ className: resolveClassName(className, state) });
        }}
        {...props}
      />
    </AvatarStyleContext>
  );
}
