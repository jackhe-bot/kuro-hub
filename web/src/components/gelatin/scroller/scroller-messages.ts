export const scrollerMessages = {
  previous: "Scroll back",
  next: "Scroll forward",
};

export type ScrollerMessages = typeof scrollerMessages;

declare module "../controls/messages" {
  interface ComponentMessages {
    scroller: ScrollerMessages;
  }
}
