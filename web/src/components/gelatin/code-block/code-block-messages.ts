export const codeBlockMessages = {
  copy: "Copy code",
  wrap: "Wrap lines",
  region: (language: string) => {
    return `${language} code`;
  },
  showAll: (count: string) => {
    return `Show all ${count} lines`;
  },
  showFewer: "Show fewer lines",
  packageManager: "Package manager",
  writing: "Writing",
  lines: (count: string): string => {
    return count === "1" ? "line" : "lines";
  },
  wrote: (count: string) => {
    return count === "1" ? "Wrote 1 line" : `Wrote ${count} lines`;
  },
  stopped: "Stopped. The code may be incomplete.",
  cutOff: "The reply ended before this block closed.",
};

export type CodeBlockMessages = typeof codeBlockMessages;

declare module "../controls/messages" {
  interface ComponentMessages {
    codeBlock: CodeBlockMessages;
  }
}
