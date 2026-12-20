import { PersonFace } from "@/components/gelatin/generated-avatar/person-face";
import { BuildingsIcon } from "@phosphor-icons/react/ssr";

import type { SidebarSwitcherItem } from "./sidebar-switcher-item";
import { SidebarTile } from "./sidebar-tile";

type SidebarSwitcherTileProps = Readonly<{
  item: SidebarSwitcherItem;
  size?: "xs" | "default";
}>;

export function SidebarSwitcherTile({ item, size }: SidebarSwitcherTileProps) {
  if (item.person !== undefined) {
    return (
      <SidebarTile size={size}>
        <PersonFace name={item.person} />
      </SidebarTile>
    );
  }
  const Logo = item.logo;
  return Logo === undefined ? (
    <SidebarTile size={size} logo={BuildingsIcon} />
  ) : (
    <SidebarTile size={size}>
      <Logo />
    </SidebarTile>
  );
}
