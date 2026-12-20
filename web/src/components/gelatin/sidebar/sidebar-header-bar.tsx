import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { mergeProps, type PartProps, renderElement } from "@ui-sdk/react/primitive";

type SidebarHeaderBarProps = PartProps<"div">;

export function SidebarHeaderBar({ className, render, ...props }: SidebarHeaderBarProps) {
  return renderElement(
    "div",
    mergeProps({ "data-slot": "sidebar-header-bar" }, props, {
      className: cn("flex min-w-0 items-center gap-1", resolveClassName(className, {})),
    }),
    render,
  );
}
