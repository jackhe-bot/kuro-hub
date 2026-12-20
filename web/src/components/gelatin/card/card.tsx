import { ControlsProvider } from "@/components/gelatin/controls/controls-provider";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";
import type { ReactNode } from "react";

const card = tv({
  base: [
    "group/card flex flex-col gap-(--card-spacing) overflow-hidden bg-card py-(--card-spacing) text-sm wrap-break-word text-card-foreground",
    "has-[>[data-slot=aspect-ratio]:first-child]:pt-0 has-[>[data-slot=image]:first-child]:pt-0",
    "has-[>[data-slot=aspect-ratio]:last-child]:pb-0 has-[>[data-slot=image]:last-child]:pb-0",
    "transition-[border-color,box-shadow] duration-(--duration-hover) ease-(--ease-hover)",
    "outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
  ],
  variants: {
    appearance: {
      default: "rounded-xl border border-border shadow-sm [&[href]]:hover:border-foreground/20",
      native: "rounded-2xl shadow-md ring-1 ring-foreground/6 [&[href]]:hover:ring-foreground/15",
    },
    size: {
      default: "[--card-spacing:calc(var(--spacing)*6)]",
      sm: "[--card-spacing:calc(var(--spacing)*4)]",
    },
    variant: {
      default: "",
      selected: "",
      dashed: "",
    },
    flush: {
      true: "[--card-spacing:0px]",
      false: "",
    },
  },
  compoundVariants: [
    { appearance: "default", variant: "selected", className: "border-foreground/40" },
    { appearance: "default", variant: "dashed", className: "border-dashed shadow-none" },
    { appearance: "native", variant: "selected", className: "ring-foreground/40" },
    {
      appearance: "native",
      variant: "dashed",
      className: "border border-dashed border-foreground/15 shadow-none ring-0",
    },
  ],
  defaultVariants: { appearance: "default", size: "default", variant: "default", flush: false },
});

type CardProps = Omit<PartProps<"div">, "children"> & {
  appearance?: Appearance;
  size?: "default" | "sm";
  variant?: "default" | "selected" | "dashed";
  flush?: boolean;
  children?: ReactNode;
};

export function Card({
  appearance: appearanceProp,
  size = "default",
  variant = "default",
  flush = false,
  className: classNameProp,
  children,
  render,
  ...props
}: CardProps) {
  const className = resolveClassName(classNameProp, {});
  const appearance = useAppearance(appearanceProp);
  return renderElement(
    "div",
    {
      "data-appearance": appearance,
      "data-size": size,
      "data-variant": variant,
      "data-flush": flush ? "" : undefined,
      className: card({ appearance, size, variant, flush, className }),
      ...props,
      "data-slot": "card",
      children: <ControlsProvider appearance={appearance}>{children}</ControlsProvider>,
    },
    render,
  );
}
