import type { ToastMessages } from "./toast-messages";

export const arabicMessages = {
  toast: {
    notifications: "الإشعارات",
    repeated: (count) => {
      return `ظهر ${count} مرات`;
    },
  } satisfies ToastMessages,
};
