export const dropdownMenuMessages = {
  filter: "Filter",
  clearFilter: "Clear filter",
  empty: "No matches",
};

export type DropdownMenuMessages = typeof dropdownMenuMessages;

declare module "../controls/messages" {
  interface ComponentMessages {
    dropdownMenu: DropdownMenuMessages;
  }
}
