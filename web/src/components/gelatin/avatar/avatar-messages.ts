export const avatarMessages = {
  more: (count: string) => {
    return `${count} more people`;
  },
};

export type AvatarMessages = typeof avatarMessages;

declare module "../controls/messages" {
  interface ComponentMessages {
    avatar: AvatarMessages;
  }
}
