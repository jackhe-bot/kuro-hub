import { useMessages } from "@/components/gelatin/controls/messages";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { scrollJumpButton } from "@/components/gelatin/styles/scroll-jump-button";
import { ArrowDownIcon } from "@phosphor-icons/react/ssr";
import { ScrollAreaScrollToEnd as ScrollAreaScrollToEndPrimitive } from "@ui-sdk/react/scroll-area";
import type { ComponentProps } from "react";

import { scrollAreaMessages } from "./scroll-area-messages";

type ScrollAreaScrollToEndProps = ComponentProps<typeof ScrollAreaScrollToEndPrimitive>;

export function ScrollAreaScrollToEnd({
  className,
  children,
  ...props
}: ScrollAreaScrollToEndProps) {
  const messages = useMessages("scrollArea", scrollAreaMessages);
  return (
    <ScrollAreaScrollToEndPrimitive
      aria-label={messages.scrollToEnd}
      className={(state) => {
        return scrollJumpButton({ edge: "end", className: resolveClassName(className, state) });
      }}
      {...props}
    >
      {children ?? <ArrowDownIcon aria-hidden />}
    </ScrollAreaScrollToEndPrimitive>
  );
}
