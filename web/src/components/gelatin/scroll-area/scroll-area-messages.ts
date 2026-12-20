export const scrollAreaMessages = {
  scrollToEnd: "Scroll to bottom",
};

export type ScrollAreaMessages = typeof scrollAreaMessages;

declare module "../controls/messages" {
  interface ComponentMessages {
    scrollArea: ScrollAreaMessages;
  }
}
