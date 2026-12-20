import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type DropdownMenuListProps = PartProps<"div">;

export function DropdownMenuList({
  className: classNameProp,
  render,
  ...props
}: DropdownMenuListProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    {
      "data-slot": "dropdown-menu-list",
      role: "none",
      className: cn("group/menu-list relative min-h-0 flex-1 overflow-y-auto", className),
      ...props,
    },
    render,
  );
}
