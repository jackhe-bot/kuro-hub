import { ControlsProvider } from "@/components/gelatin/controls/controls-provider";
import { useMessages } from "@/components/gelatin/controls/messages";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import type { ComponentProps } from "react";

import { ToastAction } from "./toast-action";
import { ToastClose } from "./toast-close";
import { ToastContent } from "./toast-content";
import { ToastDescription } from "./toast-description";
import { ToastIcon } from "./toast-icon";
import { toastMessages } from "./toast-messages";
import { queueToaster, toast, type ToastQueue, toastRepeat } from "./toast-queue";
import { ToastRegion } from "./toast-region";
import { ToastTitle } from "./toast-title";
import { Toast } from "./toast";

type ToasterProps = Omit<ComponentProps<typeof ToastRegion>, "children" | "toaster"> & {
  toaster?: ToastQueue;
  appearance?: Appearance;
  variant?: "default" | "inverse";
};

export function Toaster({
  side = "bottom",
  align = "end",
  toaster: queue = toast,
  appearance: appearanceProp,
  variant = "default",
  className,
  ...props
}: ToasterProps) {
  const appearance = useAppearance(appearanceProp);
  const messages = useMessages("toast", toastMessages);
  const region = queueToaster(queue);
  return (
    <ControlsProvider appearance={appearance}>
      <ToastRegion side={side} align={align} toaster={region} className={className} {...props}>
        {(item) => {
          const { count: repeat, moved } = toastRepeat(region, item.id);
          return (
            <Toast
              variant={variant}
              data-wiggle={repeat > 1 ? ["b", "a"][repeat % 2] : undefined}
              data-moved={moved ? "" : undefined}
            >
              <ToastIcon type={item.type} />
              <ToastContent>
                <div className="flex min-w-0 items-center gap-1.5">
                  <ToastTitle />
                  {repeat > 1 ? (
                    <span
                      key={repeat}
                      className="inline-flex h-4.5 min-w-4.5 shrink-0 animate-toast-count items-center justify-center rounded-full bg-muted px-1.5 text-[11px] leading-none font-medium text-muted-foreground tabular-nums"
                    >
                      <span aria-hidden>×{repeat}</span>
                      <span className="sr-only">{messages.repeated(String(repeat))}</span>
                    </span>
                  ) : null}
                </div>
                {item.description === undefined ||
                item.description === null ||
                item.description === "" ? null : (
                  <ToastDescription />
                )}
              </ToastContent>
              {item.action ? <ToastAction /> : null}
              {}
              {item.type === "loading" ? null : <ToastClose />}
            </Toast>
          );
        }}
      </ToastRegion>
    </ControlsProvider>
  );
}
