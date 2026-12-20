import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { Toast as ToastPrimitive } from "@ui-sdk/react/toast";
import type { ComponentProps } from "react";

const toast = tv({
  base: [
    "group/toast absolute inset-x-0 flex items-center gap-3 overflow-hidden p-4 text-sm select-none",
    "z-[calc(100-var(--toast-index))] h-(--toast-height) bg-popover text-popover-foreground",
    "[translate:calc(var(--toast-swipe-x,0px)+var(--exit-x,0px))_calc(var(--y)+var(--toast-swipe-y,0px)+var(--exit-y,0px))] [scale:calc(1-var(--toast-index)*0.05)] [--y:calc(var(--toast-index)*-12px)]",
    "transition-[translate,scale,opacity,height] duration-(--duration-slow) ease-(--ease-out-strong)",
    "in-data-[side=bottom]:bottom-0 in-data-[side=top]:top-0 in-data-[side=top]:[--y:calc(var(--toast-index)*12px)]",
    "not-data-front:not-data-expanded:h-(--toast-front-height)",
    "data-expanded:[scale:1] data-expanded:[--y:calc(-1*(var(--toast-offset)+var(--toast-index)*12px))] in-data-[side=top]:data-expanded:[--y:calc(var(--toast-offset)+var(--toast-index)*12px)]",
    "data-starting-style:transition-none data-starting-style:data-front:[--y:100%] in-data-[side=top]:data-starting-style:data-front:[--y:-100%]",
    "data-ending-style:opacity-0 data-ending-style:duration-(--duration-base) data-ending-style:ease-(--ease-panel) data-starting-style:not-data-front:opacity-0 data-swiping:transition-none",
    "data-ending-style:data-front:not-data-swipe-direction:[--exit-y:150%] in-data-[side=top]:data-ending-style:data-front:not-data-swipe-direction:[--exit-y:-150%]",
    "data-[swipe-direction=down]:data-ending-style:[--exit-y:150%] data-[swipe-direction=left]:data-ending-style:[--exit-x:-150%] data-[swipe-direction=right]:data-ending-style:[--exit-x:150%] data-[swipe-direction=up]:data-ending-style:[--exit-y:-150%]",
    "*:transition-opacity *:duration-(--duration-slow) *:ease-(--ease-out-strong) not-data-front:not-data-expanded:*:opacity-0",
    "data-moved:[animation-delay:var(--duration-slow)] data-[wiggle=a]:animate-toast-wiggle-a data-[wiggle=b]:animate-toast-wiggle-b",
  ],
  variants: {
    appearance: {
      default: "rounded-lg border border-border shadow-lg",
      native: "rounded-2xl border border-transparent shadow-xl ring-1 ring-foreground/6",
    },
    variant: {
      default: "",
      inverse: "border-transparent bg-foreground text-background",
    },
  },
  defaultVariants: { appearance: "default", variant: "default" },
});

type ToastProps = ComponentProps<typeof ToastPrimitive> & {
  appearance?: Appearance;
  variant?: "default" | "inverse";
};

export function Toast({
  appearance: appearanceProp,
  variant = "default",
  className,
  ...props
}: ToastProps) {
  const appearance = useAppearance(appearanceProp);
  return (
    <ToastPrimitive
      data-appearance={appearance}
      data-variant={variant}
      className={(state) => {
        return toast({ appearance, variant, className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
