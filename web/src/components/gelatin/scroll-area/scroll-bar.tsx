import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { ScrollAreaScrollbar, ScrollAreaThumb } from "@ui-sdk/react/scroll-area";
import type { ComponentProps } from "react";

const scrollBar = tv({
  slots: {
    bar: [
      "absolute flex touch-none p-px opacity-0 transition-opacity duration-(--duration-fade) ease-(--ease-fade) select-none data-visible:opacity-100",
      "data-[orientation=vertical]:end-0 data-[orientation=vertical]:top-0 data-[orientation=vertical]:bottom-(--scroll-area-corner-height) data-[orientation=vertical]:w-2.5 data-[orientation=vertical]:border-s data-[orientation=vertical]:border-s-transparent",
      "data-[orientation=horizontal]:start-0 data-[orientation=horizontal]:end-(--scroll-area-corner-width) data-[orientation=horizontal]:bottom-0 data-[orientation=horizontal]:h-2.5 data-[orientation=horizontal]:flex-col data-[orientation=horizontal]:border-t data-[orientation=horizontal]:border-t-transparent",
    ],
    thumb:
      "relative flex-1 rounded-full bg-foreground/25 transition-colors duration-(--duration-hover) ease-(--ease-hover) hover:bg-foreground/40 data-dragging:bg-foreground/40",
  },
});

type ScrollBarProps = ComponentProps<typeof ScrollAreaScrollbar>;

export function ScrollBar({ orientation = "vertical", className, ...props }: ScrollBarProps) {
  const slots = scrollBar();
  return (
    <ScrollAreaScrollbar
      orientation={orientation}
      className={(state) => {
        return slots.bar({ className: resolveClassName(className, state) });
      }}
      {...props}
    >
      <ScrollAreaThumb className={slots.thumb()} />
    </ScrollAreaScrollbar>
  );
}
