import { useMessages } from "@/components/gelatin/controls/messages";
import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { ToastRegion as ToastRegionPrimitive } from "@ui-sdk/react/toast";
import type { ComponentProps } from "react";

import { toastMessages } from "./toast-messages";

type ToastRegionProps = ComponentProps<typeof ToastRegionPrimitive>;

export function ToastRegion({ className, ...props }: ToastRegionProps) {
  const messages = useMessages("toast", toastMessages);
  return (
    <ToastRegionPrimitive
      aria-label={messages.notifications}
      className={(state) => {
        return cn(
          "fixed z-[100] h-(--toast-front-height) w-89 max-w-[calc(100vw-2rem)] data-expanded:h-[calc(var(--toast-stack-height)+(var(--toast-count)-1)*12px)]",
          "transition-[translate] duration-(--duration-base) ease-(--ease-panel)",
          "data-[side=bottom]:data-[align=center]:translate-y-[calc(env(safe-area-inset-bottom)-var(--action-bar-offset,env(safe-area-inset-bottom)))] max-sm:data-[side=bottom]:translate-y-[calc(env(safe-area-inset-bottom)-var(--action-bar-offset,env(safe-area-inset-bottom)))]",
          "data-[align=center]:left-1/2 data-[align=center]:-translate-x-1/2 data-[align=end]:end-4 data-[align=start]:start-4 data-[side=bottom]:bottom-[calc(1rem+max(env(safe-area-inset-bottom),var(--keyboard-inset,0px)))] data-[side=top]:top-[calc(1rem+env(safe-area-inset-top))]",
          resolveClassName(className, state),
        );
      }}
      {...props}
    />
  );
}
