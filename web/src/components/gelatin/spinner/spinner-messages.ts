export const spinnerMessages = {
  label: "Loading",
};

export type SpinnerMessages = typeof spinnerMessages;

declare module "../controls/messages" {
  interface ComponentMessages {
    spinner: SpinnerMessages;
  }
}
