export const tabsMessages = {
  instructions: "To move this tab, press Alt and an arrow key, or drag it.",
  grabbed: (label: string, position: string, total: string) => {
    return `${label} picked up, tab ${position} of ${total}.`;
  },
  moved: (label: string, position: string, total: string) => {
    return `${label} moved to tab ${position} of ${total}.`;
  },
  dropped: (label: string, position: string, total: string) => {
    return `${label} dropped at tab ${position} of ${total}.`;
  },
  canceled: (label: string) => {
    return `${label} returned to its place.`;
  },
  blocked: (label: string, locked: string) => {
    return `${label} can’t move past ${locked}, which stays in place.`;
  },
  reorder: (label: string) => {
    return `Move ${label}`;
  },
};

export type TabsMessages = typeof tabsMessages;

declare module "../controls/messages" {
  interface ComponentMessages {
    tabs: TabsMessages;
  }
}
