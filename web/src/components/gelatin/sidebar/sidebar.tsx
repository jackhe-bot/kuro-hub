"use client";

import { Sheet } from "@/components/gelatin/sheet/sheet";
import { SheetContent } from "@/components/gelatin/sheet/sheet-content";
import { SheetDescription } from "@/components/gelatin/sheet/sheet-description";
import { SheetTitle } from "@/components/gelatin/sheet/sheet-title";
import { ControlsProvider } from "@/components/gelatin/controls/controls-provider";
import { useMessages } from "@/components/gelatin/controls/messages";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { tv } from "@/components/gelatin/styles/tv";
import type { ComponentProps } from "react";

import { useSidebar } from "./sidebar-context";
import { sidebarMessages } from "./sidebar-messages";
import { bindSidebarMoving } from "./sidebar-moving";
import { SidebarRowTooltip } from "./sidebar-row-tooltip";

const sidebar = tv({
  slots: {
    root: "group/sidebar peer/sidebar hidden text-sidebar-foreground md:block",
    gap: "relative w-(--sidebar-width) shrink-0 bg-transparent transition-[width] duration-(--duration-panel) ease-(--ease-panel) sidebar-offcanvas:w-0",
    container: [
      "inset-y-0 z-10 hidden w-(--sidebar-width) md:flex",
      "transition-[translate,width,visibility] duration-(--duration-panel) ease-(--ease-panel) sidebar-offcanvas:invisible",
    ],
    inner: [
      "flex size-full min-w-0 flex-col overflow-clip bg-sidebar",
      "[--sidebar-inner-width:calc(var(--sidebar-width)-1px)] group-data-[variant=floating]/sidebar:[--sidebar-inner-width:calc(var(--sidebar-width)-1rem-2px)] group-data-[variant=inset]/sidebar:[--sidebar-inner-width:calc(var(--sidebar-width)-1rem)]",
      "group-data-moving/sidebar:[&_.truncate]:text-clip group-data-moving/sidebar:[&_[data-slot$=menu-button]>span:last-child]:text-clip",
    ],
  },
  variants: {
    side: {
      start: {
        container:
          "start-0 sidebar-offcanvas:-translate-x-full sidebar-offcanvas:rtl:translate-x-full",
      },
      end: {
        container:
          "end-0 sidebar-offcanvas:translate-x-full sidebar-offcanvas:rtl:-translate-x-full",
      },
    },
    variant: {
      sidebar: {
        gap: "sidebar-icon:w-(--sidebar-width-icon)",
        container: "border-sidebar-border sidebar-icon:w-(--sidebar-width-icon)",
      },
      floating: {
        gap: "sidebar-icon:w-[calc(var(--sidebar-width-icon)+1rem)]",
        container: "p-2 sidebar-icon:w-[calc(var(--sidebar-width-icon)+1rem+2px)]",
        inner: "rounded-xl border border-sidebar-border shadow-sm",
      },
      inset: {
        gap: "sidebar-icon:w-[calc(var(--sidebar-width-icon)+1rem)]",
        container: "p-2 sidebar-icon:w-[calc(var(--sidebar-width-icon)+1rem+2px)]",
      },
    },
    appearance: { default: {}, native: {} },
    contained: {
      true: { container: "absolute h-full" },
      false: { container: "fixed h-svh" },
    },
  },
  compoundVariants: [
    {
      variant: "floating",
      appearance: "native",
      className: {
        inner:
          "rounded-[calc(var(--radius-lg)+min(0.5rem,var(--radius-lg)*999))] border-transparent shadow-md ring-1 ring-foreground/6",
      },
    },
    { variant: "sidebar", side: "start", className: { container: "border-e" } },
    { variant: "sidebar", side: "end", className: { container: "border-s" } },
  ],
  defaultVariants: { side: "start", variant: "sidebar", contained: false, appearance: "default" },
});

type SidebarProps = ComponentProps<"div"> & {
  side?: "start" | "end";
  variant?: "sidebar" | "floating" | "inset";
  collapsible?: "offcanvas" | "icon" | "none";
  appearance?: Appearance;
};

export function Sidebar({
  side = "start",
  variant = "sidebar",
  collapsible = "offcanvas",
  appearance: appearanceProp,
  className,
  children,
  ...props
}: SidebarProps) {
  const messages = useMessages("sidebar", sidebarMessages);
  const { openMobile, setOpenMobile, panelId, contained, state, preference } = useSidebar();
  const appearance = useAppearance(appearanceProp);
  const slots = sidebar({ side, variant, contained, appearance });

  const watchMoves = (root: HTMLDivElement) => {
    return bindSidebarMoving(root, preference);
  };

  if (collapsible === "none") {
    return (
      <div
        data-slot="sidebar"
        data-appearance={appearance}
        className={slots.inner({
          className: ["w-(--sidebar-width) text-sidebar-foreground", className],
        })}
        {...props}
      >
        <ControlsProvider appearance={appearance}>{children}</ControlsProvider>
        <SidebarRowTooltip collapsible={collapsible} />
      </div>
    );
  }
  return (
    <>
      <Sheet open={openMobile} onOpenChange={setOpenMobile} side={side}>
        <SheetContent
          id={`${panelId}-sheet`}
          data-part="sidebar"
          data-mobile=""
          showCloseButton={false}
          className="w-(--sidebar-width) max-w-[85vw] bg-sidebar p-0 text-sidebar-foreground [--sidebar-width:18rem]"
        >
          <SheetTitle className="sr-only">{messages.title}</SheetTitle>
          <SheetDescription className="sr-only">{messages.description}</SheetDescription>
          <div className="flex size-full min-h-0 flex-col">
            <ControlsProvider appearance={appearance}>{children}</ControlsProvider>
          </div>
        </SheetContent>
      </Sheet>
      <div
        ref={watchMoves}
        data-slot="sidebar"
        data-state={state}
        data-side={side}
        data-variant={variant}
        data-collapsible={collapsible}
        data-appearance={appearance}
        className={slots.root()}
      >
        <div data-slot="sidebar-gap" className={slots.gap()} />
        <div
          id={panelId}
          data-slot="sidebar-container"
          className={slots.container({ className })}
          {...props}
        >
          <div data-slot="sidebar-inner" className={slots.inner()}>
            <ControlsProvider appearance={appearance}>{children}</ControlsProvider>
          </div>
        </div>
        <SidebarRowTooltip collapsible={collapsible} />
      </div>
    </>
  );
}
