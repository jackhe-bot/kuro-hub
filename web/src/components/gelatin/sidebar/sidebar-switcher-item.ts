import type { ElementType } from "react";

export type SidebarSwitcherItem = Readonly<{
  id: string;
  name: string;
  detail?: string;
  logo?: ElementType;
  person?: string;
}>;
