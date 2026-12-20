import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { popupArrow } from "@/components/gelatin/styles/popup-arrow";
import { popupMotion } from "@/components/gelatin/styles/popup-motion";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { TooltipArrow, TooltipContent as TooltipContentPrimitive } from "@ui-sdk/react/tooltip";
import type { ComponentProps } from "react";

const tooltipContent = tv({
  extend: popupMotion,
  base: "z-50 w-fit max-w-xs px-3 py-1.5 text-xs text-balance",
  variants: {
    appearance: {
      default: "rounded-md bg-foreground text-background",
      native: "rounded-lg bg-popover text-popover-foreground shadow-lg ring-1 ring-foreground/6",
    },
  },
  defaultVariants: { appearance: "default" },
});

type TooltipContentProps = ComponentProps<typeof TooltipContentPrimitive> & {
  appearance?: Appearance;
  inline?: boolean;
};

export function TooltipContent({
  sideOffset = 7,
  appearance: appearanceProp,
  inline = false,
  className,
  children,
  ...props
}: TooltipContentProps) {
  const appearance = useAppearance(appearanceProp);
  return (
    <TooltipContentPrimitive
      sideOffset={sideOffset}
      {...(inline ? { render: <span /> } : {})}
      data-appearance={appearance}
      className={(state) => {
        return tooltipContent({ appearance, className: resolveClassName(className, state) });
      }}
      {...props}
    >
      {(state) => {
        return (
          <>
            {typeof children === "function" ? children(state) : children}
            <TooltipArrow
              {...(inline ? { render: <span /> } : {})}
              className={popupArrow({ tone: "tooltip", appearance })}
            />
          </>
        );
      }}
    </TooltipContentPrimitive>
  );
}
