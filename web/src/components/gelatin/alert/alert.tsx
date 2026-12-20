import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";
import type { VariantProps } from "tailwind-variants/config";

const alert = tv({
  base: [
    "relative grid w-full grid-cols-[0_1fr] content-start items-start gap-y-0.5 border px-4 py-3 text-sm",
    "has-[>svg]:grid-cols-[calc(var(--spacing)*4)_1fr] has-[>svg]:gap-x-3 [&>svg]:size-4 [&>svg]:translate-y-0.5 [&>svg]:text-current",
    "has-data-[slot=alert-action]:pe-20",
  ],
  variants: {
    variant: {
      default: "text-card-foreground",
      destructive: "text-destructive-soft-foreground",
      success: "text-success-soft-foreground",
      warning: "text-warning-soft-foreground",
      info: "text-info-soft-foreground",
    },
    appearance: {
      default: "rounded-lg bg-card",
      native: "rounded-xl border-transparent",
    },
  },
  compoundVariants: [
    { appearance: "default", variant: "default", className: "border-border" },
    { appearance: "default", variant: "destructive", className: "border-destructive-border" },
    { appearance: "default", variant: "success", className: "border-success-border" },
    { appearance: "default", variant: "warning", className: "border-warning-border" },
    { appearance: "default", variant: "info", className: "border-info-border" },
    { appearance: "native", variant: "default", className: "bg-muted" },
    { appearance: "native", variant: "destructive", className: "bg-destructive-soft" },
    { appearance: "native", variant: "success", className: "bg-success-soft" },
    { appearance: "native", variant: "warning", className: "bg-warning-soft" },
    { appearance: "native", variant: "info", className: "bg-info-soft" },
  ],
  defaultVariants: { variant: "default", appearance: "default" },
});

type AlertProps = PartProps<"div"> & VariantProps<typeof alert>;

export function Alert({
  variant = "default",
  appearance: appearanceProp,
  className: classNameProp,
  render,
  ...props
}: AlertProps) {
  const className = resolveClassName(classNameProp, {});
  const appearance = useAppearance(appearanceProp);
  return renderElement(
    "div",
    {
      "data-slot": "alert",
      role: "alert",
      "data-variant": variant,
      "data-appearance": appearance,
      className: alert({ variant, appearance, className }),
      ...props,
    },
    render,
  );
}
