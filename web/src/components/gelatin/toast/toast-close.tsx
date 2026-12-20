import { buttonVariants } from "@/components/gelatin/button/button-variants";
import { commonMessages, useMessages } from "@/components/gelatin/controls/messages";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { XIcon } from "@phosphor-icons/react/ssr";
import { ToastClose as ToastClosePrimitive } from "@ui-sdk/react/toast";
import type { ComponentProps } from "react";

type ToastCloseProps = ComponentProps<typeof ToastClosePrimitive>;

export function ToastClose({ className, children, ...props }: ToastCloseProps) {
  const messages = useMessages("common", commonMessages);
  const appearance = useAppearance(undefined);
  return (
    <ToastClosePrimitive
      aria-label={messages.dismiss}
      className={(state) => {
        return buttonVariants({
          variant: "ghost",
          size: "icon-xs",
          appearance,
          className: [
            "hit-area -ms-1.5 -me-1.5 shrink-0 text-muted-foreground",
            resolveClassName(className, state),
          ],
        });
      }}
      {...props}
    >
      {children ?? <XIcon aria-hidden />}
    </ToastClosePrimitive>
  );
}
