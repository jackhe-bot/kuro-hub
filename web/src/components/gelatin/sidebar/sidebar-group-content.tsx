import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type SidebarGroupContentProps = PartProps<"div">;

export function SidebarGroupContent({
  className: classNameProp,
  render,
  ...props
}: SidebarGroupContentProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    {
      "data-slot": "sidebar-group-content",
      className: cn("w-full text-sm", className),
      ...props,
    },
    render,
  );
}
