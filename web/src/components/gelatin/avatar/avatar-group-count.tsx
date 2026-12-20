"use client";

import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";
import { use } from "react";

import { AvatarGroupContext } from "./avatar-context";
import { type AvatarRounded, type AvatarSize, avatarVariants } from "./avatar-variants";

type AvatarGroupCountProps = PartProps<"span"> & {
  size?: AvatarSize;
  rounded?: AvatarRounded;
};

export function AvatarGroupCount({
  size,
  rounded,
  className: classNameProp,
  render,
  ...props
}: AvatarGroupCountProps) {
  const group = use(AvatarGroupContext);
  const className = resolveClassName(classNameProp, {});
  const style = {
    size: size ?? group?.size ?? "default",
    rounded: rounded ?? group?.rounded ?? "full",
  };
  return renderElement(
    "span",
    {
      "data-slot": "avatar-group-count",
      className: avatarVariants(style).count({ className }),
      ...props,
    },
    render,
  );
}
