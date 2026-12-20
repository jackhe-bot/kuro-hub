import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { ToastTitle as ToastTitlePrimitive } from "@ui-sdk/react/toast";
import type { ComponentProps } from "react";

type ToastTitleProps = ComponentProps<typeof ToastTitlePrimitive>;

export function ToastTitle({ className, ...props }: ToastTitleProps) {
  return (
    <ToastTitlePrimitive
      className={(state) => {
        return cn("font-medium", resolveClassName(className, state));
      }}
      {...props}
    />
  );
}
