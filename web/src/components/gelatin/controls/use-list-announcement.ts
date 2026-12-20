import { commonMessages, useMessages } from "./messages";

type ListChange =
  | Readonly<{ type: "results"; count: number; query: string; loading: boolean }>
  | Readonly<{ type: "removed"; label: string }>;

export function useListAnnouncement(): (change: ListChange) => string {
  const common = useMessages("common", commonMessages);
  return (change) => {
    if (change.type === "removed") {
      return common.removed(change.label);
    }
    if (change.loading) {
      return common.loading;
    }
    return change.count === 0 ? common.noResults : common.results(String(change.count));
  };
}
