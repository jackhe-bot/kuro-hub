export const toastMessages = {
  notifications: "Notifications",
  repeated: (count: string) => {
    return `Shown ${count} times`;
  },
};

export type ToastMessages = typeof toastMessages;

declare module "../controls/messages" {
  interface ComponentMessages {
    toast: ToastMessages;
  }
}
