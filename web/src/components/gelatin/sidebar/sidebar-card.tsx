import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { mergeProps, type PartProps, renderElement } from "@ui-sdk/react/primitive";

import { type SidebarCardInset, sidebarCardVariants } from "./sidebar-card-variants";

type SidebarCardProps = PartProps<"div"> & Readonly<{ inset?: SidebarCardInset }>;

export function SidebarCard({ inset, className, render, ...props }: SidebarCardProps) {
  const appearance = useAppearance(undefined);
  return renderElement(
    "div",
    mergeProps(
      {
        "data-slot": "sidebar-card",
        "data-appearance": appearance,
      },
      props,
      {
        className: sidebarCardVariants({ inset, appearance }).root({
          className: resolveClassName(className, {}),
        }),
      },
    ),
    render,
  );
}
