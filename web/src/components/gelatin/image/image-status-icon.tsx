import { cn } from "@/components/gelatin/styles/cn";
import { ImageBrokenIcon, ImageIcon } from "@phosphor-icons/react/ssr";
import type { ComponentProps } from "react";

type ImageStatusIconProps = Omit<ComponentProps<"span">, "status" | "children"> &
  Readonly<{ status: "idle" | "error" }>;

export function ImageStatusIcon({ status, className, ...props }: ImageStatusIconProps) {
  return (
    <span
      data-slot="image-icon"
      className={cn("absolute inset-0 flex items-center justify-center", className)}
      {...props}
    >
      {status === "idle" ? <ImageIcon aria-hidden /> : <ImageBrokenIcon aria-hidden />}
    </span>
  );
}
