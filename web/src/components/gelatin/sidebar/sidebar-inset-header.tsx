import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";
import type { ReactNode } from "react";

import { SidebarTrigger } from "./sidebar-trigger";

const sidebarInsetHeader = tv({
  slots: {
    root: "flex h-13 w-full min-w-0 shrink-0 items-center gap-1 border-b bg-background px-2.5 text-foreground sm:gap-2 sm:px-3",
    trigger: "md:hidden",
  },
});

type SidebarInsetHeaderProps = Omit<PartProps<"header">, "children"> &
  Readonly<{ children?: ReactNode }>;

export function SidebarInsetHeader({
  className: classNameProp,
  render,
  children,
  ...props
}: SidebarInsetHeaderProps) {
  const slots = sidebarInsetHeader();
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "header",
    {
      "data-slot": "sidebar-inset-header",
      className: slots.root({ className }),
      children: (
        <>
          <SidebarTrigger className={slots.trigger()} />
          {children}
        </>
      ),
      ...props,
    },
    render,
  );
}
