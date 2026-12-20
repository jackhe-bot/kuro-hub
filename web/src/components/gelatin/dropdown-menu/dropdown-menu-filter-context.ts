import { matchRanges } from "@ui-sdk/core/text-match";
import { createContext, use } from "react";

export type DropdownMenuFilterValue = { query: string; setQuery: (query: string) => void };

export const DropdownMenuFilterContext = createContext<DropdownMenuFilterValue | null>(null);

export function useFilteredOut(text: string | undefined) {
  const filter = use(DropdownMenuFilterContext);
  if (filter === null || filter.query.trim() === "") {
    return false;
  }
  return matchRanges(text ?? "", filter.query, "contains").length === 0;
}

export function useMenuFilterQuery() {
  return use(DropdownMenuFilterContext)?.query ?? "";
}
