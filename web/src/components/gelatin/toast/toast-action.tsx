import { buttonVariants } from "@/components/gelatin/button/button-variants";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { ToastAction as ToastActionPrimitive } from "@ui-sdk/react/toast";
import type { ComponentProps } from "react";

type ToastActionProps = ComponentProps<typeof ToastActionPrimitive>;

export function ToastAction({ className, ...props }: ToastActionProps) {
  const appearance = useAppearance(undefined);
  return (
    <ToastActionPrimitive
      className={(state) => {
        return buttonVariants({
          size: "xs",
          appearance,
          className: ["ms-auto shrink-0", resolveClassName(className, state)],
        });
      }}
      {...props}
    />
  );
}
