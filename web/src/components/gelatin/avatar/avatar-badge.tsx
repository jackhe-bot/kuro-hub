"use client";

import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";
import { use } from "react";

import { AvatarStyleContext } from "./avatar-context";
import { avatarBadgeVariants, avatarVariants } from "./avatar-variants";

type AvatarBadgeProps = PartProps<"span"> & {
  status?: "default" | "online" | "away" | "busy" | "offline";
};

export function AvatarBadge({
  status = "default",
  className: classNameProp,
  render,
  ...props
}: AvatarBadgeProps) {
  const { size } = use(AvatarStyleContext);
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "span",
    {
      "data-slot": "avatar-badge",
      "data-status": status,
      className: avatarVariants({ size }).badge({
        className: avatarBadgeVariants({ status, className }),
      }),
      ...props,
    },
    render,
  );
}
