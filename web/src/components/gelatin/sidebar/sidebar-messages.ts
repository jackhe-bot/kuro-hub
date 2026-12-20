export const sidebarMessages = {
  toggle: "Toggle sidebar",
  title: "Sidebar",
  description: "The app's navigation.",
  collapse: "Collapse sidebar",
  search: "Search",
  account: (name: string) => {
    return `Account: ${name}`;
  },
  profile: "Profile",
  preferences: "Preferences",
  shortcuts: "Keyboard shortcuts",
  help: "Help and support",
  signOut: "Sign out",
  appearance: "Appearance",
  themeLight: "Light",
  themeDark: "Dark",
  themeSystem: "System",
};

export type SidebarMessages = typeof sidebarMessages;

declare module "../controls/messages" {
  interface ComponentMessages {
    sidebar: SidebarMessages;
  }
}
