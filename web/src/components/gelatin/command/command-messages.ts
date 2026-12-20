export const commandMessages = {
  dialogTitle: "Command palette",
  dialogDescription: "Search for a command to run.",
};

export type CommandMessages = typeof commandMessages;

declare module "../controls/messages" {
  interface ComponentMessages {
    command: CommandMessages;
  }
}
