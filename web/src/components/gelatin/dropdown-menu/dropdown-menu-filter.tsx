"use client";

import { useControllableState } from "@/components/gelatin/hooks/use-controllable-state";
import type { ReactNode } from "react";

import { DropdownMenuFilterContext } from "./dropdown-menu-filter-context";

type DropdownMenuFilterProps = {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  children?: ReactNode;
};

export function DropdownMenuFilter({
  value,
  defaultValue = "",
  onValueChange,
  children,
}: DropdownMenuFilterProps) {
  const [query, setQuery] = useControllableState(value, defaultValue, onValueChange);
  return (
    <DropdownMenuFilterContext value={{ query, setQuery }}>{children}</DropdownMenuFilterContext>
  );
}
