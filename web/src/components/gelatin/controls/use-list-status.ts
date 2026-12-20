import { commonMessages, useMessages } from "./messages";

type ListStatus = Readonly<{
  count: number;
  loading: boolean;
  status?: "idle" | "loading" | "error";
}>;

export function useListStatus(): (state: ListStatus) => string {
  const common = useMessages("common", commonMessages);
  return (state) => {
    if (state.loading) {
      return common.loading;
    }
    if (state.status === "error") {
      return common.loadFailed;
    }
    return state.count === 0 ? common.noResults : common.results(String(state.count));
  };
}
