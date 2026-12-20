export const spoilerMessages = {
  showMore: "Show more",
  showLess: "Show less",
};

export type SpoilerMessages = typeof spoilerMessages;

declare module "../controls/messages" {
  interface ComponentMessages {
    spoiler: SpoilerMessages;
  }
}
