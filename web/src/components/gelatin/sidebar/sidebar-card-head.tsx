import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { mergeProps, type PartProps, renderElement } from "@ui-sdk/react/primitive";

import { sidebarCardVariants } from "./sidebar-card-variants";

type SidebarCardHeadProps = PartProps<"div">;

export function SidebarCardHead({ className, render, ...props }: SidebarCardHeadProps) {
  return renderElement(
    "div",
    mergeProps({ "data-slot": "sidebar-card-head" }, props, {
      className: sidebarCardVariants().head({ className: resolveClassName(className, {}) }),
    }),
    render,
  );
}
