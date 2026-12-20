export const copyButtonMessages = {
  copy: "Copy",
  copied: "Copied",
  failed: "Couldn’t copy",
};

export type CopyButtonMessages = typeof copyButtonMessages;

declare module "../controls/messages" {
  interface ComponentMessages {
    copyButton: CopyButtonMessages;
  }
}
