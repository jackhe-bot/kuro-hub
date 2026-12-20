import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { ToastDescription as ToastDescriptionPrimitive } from "@ui-sdk/react/toast";
import type { ComponentProps } from "react";

type ToastDescriptionProps = ComponentProps<typeof ToastDescriptionPrimitive>;

export function ToastDescription({ className, ...props }: ToastDescriptionProps) {
  return (
    <ToastDescriptionPrimitive
      className={(state) => {
        return cn(
          "text-muted-foreground group-data-[variant=inverse]/toast:text-background/70",
          resolveClassName(className, state),
        );
      }}
      {...props}
    />
  );
}
