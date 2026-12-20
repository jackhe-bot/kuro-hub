import type { AvatarMessages } from "./avatar-messages";

export const arabicMessages = {
  avatar: {
    more: (count: string) => {
      return `${count} أشخاص آخرين`;
    },
  } satisfies AvatarMessages,
};
