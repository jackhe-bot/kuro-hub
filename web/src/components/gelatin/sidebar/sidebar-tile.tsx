import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import type { Icon } from "@phosphor-icons/react";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

import {
  type SidebarTileFill,
  type SidebarTileSize,
  type SidebarTileTone,
  sidebarTileVariants,
} from "./sidebar-tile-variants";

type SidebarTileProps = PartProps<"span"> &
  Readonly<{
    tone?: SidebarTileTone;
    size?: SidebarTileSize;
    fill?: SidebarTileFill;
    logo?: Icon;
  }>;

export function SidebarTile({
  tone,
  size,
  fill,
  logo: Logo,
  children,
  className: classNameProp,
  render,
  ...props
}: SidebarTileProps) {
  const className = resolveClassName(classNameProp, {});
  const appearance = useAppearance(undefined);
  return renderElement(
    "span",
    {
      "data-slot": "sidebar-tile",
      "data-size": size ?? "default",
      "data-appearance": appearance,
      "aria-hidden": true,
      className: sidebarTileVariants({ tone, size, fill, appearance, className }),
      ...props,
      children: Logo === undefined ? children : <Logo weight="fill" />,
    },
    render,
  );
}
