export const paginationMessages = {
  label: "Page navigation",
  previous: "Previous",
  next: "Next",
  first: "First page",
  last: "Last page",
};

export type PaginationMessages = typeof paginationMessages;

declare module "../controls/messages" {
  interface ComponentMessages {
    pagination: PaginationMessages;
  }
}
