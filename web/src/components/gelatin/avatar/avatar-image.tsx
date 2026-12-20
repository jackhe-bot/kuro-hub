"use client";

import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { AvatarImage as AvatarImagePrimitive } from "@ui-sdk/react/avatar";
import { type ComponentProps, use } from "react";

import { AvatarStyleContext } from "./avatar-context";
import { avatarVariants } from "./avatar-variants";

type AvatarImageProps = ComponentProps<typeof AvatarImagePrimitive>;

const FACE_FILE = /\/example-assets\/faces\//u;

export function AvatarImage({ className, ...props }: AvatarImageProps) {
  const style = use(AvatarStyleContext);
  const inline =
    props.src !== undefined && (props.src.startsWith("data:") || FACE_FILE.test(props.src));
  return (
    <AvatarImagePrimitive
      data-inline-src={inline ? "" : undefined}
      className={(state) => {
        return avatarVariants(style).image({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
