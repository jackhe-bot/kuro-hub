export type SidebarAccountPerson = Readonly<{
  name: string;
  email: string;
  imageUrl?: string;
}>;

export type SidebarAccountLinks = Readonly<{
  profile: string;
  preferences: string;
  shortcuts?: string;
  help?: string;
  signOut: string;
}>;
