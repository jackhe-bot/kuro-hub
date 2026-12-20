import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { mergeProps, type PartProps, renderElement } from "@ui-sdk/react/primitive";

import { sidebarCardVariants } from "./sidebar-card-variants";

type SidebarCardLinkProps = PartProps<"a">;

export function SidebarCardLink({ className, render, ...props }: SidebarCardLinkProps) {
  return renderElement(
    "a",
    mergeProps({ "data-slot": "sidebar-card-link" }, props, {
      className: sidebarCardVariants().link({ className: resolveClassName(className, {}) }),
    }),
    render,
  );
}
