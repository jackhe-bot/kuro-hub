import type { ComponentProps, CSSProperties, ReactNode } from "react";

import type { ImageBoxAttributes } from "./image-model";
import { ImageStatusIcon } from "./image-status-icon";

type ImageBoxProps = Omit<
  ComponentProps<"span">,
  "status" | "alt" | "className" | "style" | "attributes" | "children"
> &
  Readonly<{
    status: "idle" | "error";
    alt: string;
    className: string;
    style: CSSProperties;
    attributes: ImageBoxAttributes;
    children: ReactNode;
  }>;

export function ImageBox({
  status,
  alt,
  className,
  style,
  attributes,
  children,
  ...props
}: ImageBoxProps) {
  const named = children === undefined && alt !== "";
  return (
    <span
      {...attributes}
      data-slot="image"
      data-status={status}
      role={named ? "img" : undefined}
      aria-label={named ? alt : undefined}
      aria-hidden={children === undefined && alt === "" ? true : undefined}
      className={className}
      style={style}
      {...props}
    >
      {children}
      {named ? <ImageStatusIcon status={status} /> : null}
    </span>
  );
}
