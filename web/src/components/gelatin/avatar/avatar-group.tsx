"use client";

import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

import { AvatarGroupContext } from "./avatar-context";
import { type AvatarRounded, type AvatarSize, avatarGroupVariants } from "./avatar-variants";

type AvatarGroupProps = PartProps<"div"> & {
  size?: AvatarSize;
  rounded?: AvatarRounded;
};

export function AvatarGroup({
  size = "default",
  rounded = "full",
  className: classNameProp,
  render,
  children,
  ...props
}: AvatarGroupProps) {
  const className = resolveClassName(classNameProp, {});
  const value = { size, rounded };
  return (
    <AvatarGroupContext value={value}>
      {renderElement(
        "div",
        {
          "data-slot": "avatar-group",
          "data-size": size,
          "data-rounded": rounded,
          className: avatarGroupVariants({ size, className }),
          children,
          ...props,
        },
        render,
      )}
    </AvatarGroupContext>
  );
}
