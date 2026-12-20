import type { Icon } from "@phosphor-icons/react";

export type SidebarLinkData = Readonly<{
  id: string;
  label: string;
  href: string;
  icon: Icon;
  count?: number;
}>;
