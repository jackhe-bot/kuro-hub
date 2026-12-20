import { listSeparator } from "@/components/gelatin/styles/list-separator";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { MenuSeparator as DropdownMenuSeparatorPrimitive } from "@ui-sdk/react/menu";
import type { ComponentProps } from "react";

import { useMenuFilterQuery } from "./dropdown-menu-filter-context";

type DropdownMenuSeparatorProps = ComponentProps<typeof DropdownMenuSeparatorPrimitive>;

export function DropdownMenuSeparator({ className, ...props }: DropdownMenuSeparatorProps) {
  const query = useMenuFilterQuery();
  if (query.trim() !== "") {
    return null;
  }
  return (
    <DropdownMenuSeparatorPrimitive
      className={(state) => {
        return listSeparator({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
