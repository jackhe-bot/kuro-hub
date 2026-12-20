import { type ButtonVariantProps, buttonVariants } from "@/components/gelatin/button/button-variants";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { AlertDialogClose } from "@ui-sdk/react/alert-dialog";
import type { ComponentProps } from "react";

type AlertDialogCancelProps = ComponentProps<typeof AlertDialogClose> &
  Pick<ButtonVariantProps, "variant" | "size" | "appearance">;

export function AlertDialogCancel({
  variant = "outline",
  size = "default",
  value = "cancel",
  appearance: appearanceProp,
  className,
  ...props
}: AlertDialogCancelProps) {
  const appearance = useAppearance(appearanceProp);
  return (
    <AlertDialogClose
      value={value}
      data-variant={variant}
      data-size={size}
      data-appearance={appearance}
      className={(state) => {
        return buttonVariants({
          variant,
          size,
          appearance,
          className: resolveClassName(className, state),
        });
      }}
      {...props}
    />
  );
}
