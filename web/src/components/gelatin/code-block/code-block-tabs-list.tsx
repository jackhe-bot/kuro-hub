"use client";

import { Scroller } from "@/components/gelatin/scroller/scroller";
import { ScrollerContent } from "@/components/gelatin/scroller/scroller-content";
import { ScrollerNext } from "@/components/gelatin/scroller/scroller-next";
import { ScrollerPrevious } from "@/components/gelatin/scroller/scroller-previous";
import { TabsList } from "@/components/gelatin/tabs/tabs-list";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import type { ComponentProps } from "react";

const codeBlockTabsList = tv({
  slots: {
    scroll: "-mb-px flex-1 self-end",
    list: "h-10 w-max min-w-full justify-start before:hidden [&_[data-slot=tabs-indicator]]:translate-y-[calc(var(--active-tab-top)+var(--active-tab-height)-2px)]! has-[>[data-slot=tabs-indicator]:not([data-visible])]:[&>[data-slot=tabs-tab][data-selected]]:before:top-[calc(100%-1px)]!",
  },
});

type CodeBlockTabsListProps = Omit<ComponentProps<typeof TabsList>, "variant">;

export function CodeBlockTabsList({ className, ...props }: CodeBlockTabsListProps) {
  const slots = codeBlockTabsList();
  return (
    <Scroller data-part="code-block-tabs-scroll" className={slots.scroll()}>
      <ScrollerContent viewportProps={{ "aria-label": props["aria-label"] ?? "Code tabs" }}>
        <TabsList
          data-part="code-block-tabs-list"
          variant="line"
          size="lg"
          className={(state) => {
            return slots.list({ className: resolveClassName(className, state) });
          }}
          {...props}
        />
      </ScrollerContent>
      <ScrollerPrevious />
      <ScrollerNext />
    </Scroller>
  );
}
