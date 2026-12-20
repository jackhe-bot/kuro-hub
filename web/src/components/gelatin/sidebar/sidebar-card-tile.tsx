import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { mergeProps, type PartProps, renderElement } from "@ui-sdk/react/primitive";

import { type SidebarCardTone, sidebarCardVariants } from "./sidebar-card-variants";

type SidebarCardTileProps = PartProps<"span"> & Readonly<{ tone?: SidebarCardTone }>;

export function SidebarCardTile({ tone, className, render, ...props }: SidebarCardTileProps) {
  return renderElement(
    "span",
    mergeProps({ "data-slot": "sidebar-card-tile", "aria-hidden": true }, props, {
      className: sidebarCardVariants({ tone }).tile({
        className: resolveClassName(className, {}),
      }),
    }),
    render,
  );
}
