import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { mergeProps, type PartProps, renderElement } from "@ui-sdk/react/primitive";
import type { ReactNode } from "react";

import { sidebarCardVariants } from "./sidebar-card-variants";

type SidebarCardFigureProps = Omit<PartProps<"p">, "children"> &
  Readonly<{
    children: ReactNode;
    of?: ReactNode;
  }>;

export function SidebarCardFigure({
  children,
  of,
  className,
  render,
  ...props
}: SidebarCardFigureProps) {
  const slots = sidebarCardVariants();
  return renderElement(
    "p",
    mergeProps({ "data-slot": "sidebar-card-figure" }, props, {
      className: slots.figure({ className: resolveClassName(className, {}) }),
      children: (
        <>
          <span dir="auto" className={slots.value()}>
            {children}
          </span>
          {of === undefined ? null : (
            <span dir="auto" className={slots.of()}>
              {of}
            </span>
          )}
        </>
      ),
    }),
    render,
  );
}
