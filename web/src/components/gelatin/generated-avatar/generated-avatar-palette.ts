export type GeneratedAvatarStyle = Readonly<{
  $id?: string;
  meta?: Readonly<{
    license?: Readonly<{ name?: string }>;
    source?: Readonly<{ name?: string }>;
  }>;
}>;

export type GeneratedAvatarHue = Readonly<{ tint: string; solid: string; ink: string }>;

export type GeneratedAvatarPalette = Readonly<
  Record<"light" | "dark", readonly GeneratedAvatarHue[]>
>;

export const GENERATED_AVATAR_PALETTE: GeneratedAvatarPalette = {
  light: [
    { tint: "#ffe1d0", solid: "#e06623", ink: "#802300" },
    { tint: "#d4f3ee", solid: "#009589", ink: "#00574e" },
    { tint: "#d9edff", solid: "#2769b7", ink: "#004590" },
    { tint: "#f9eaca", solid: "#e3ae28", ink: "#604200" },
    { tint: "#f2e4ff", solid: "#915dc5", ink: "#5d258b" },
  ],
  dark: [
    { tint: "#502510", solid: "#ed7940", ink: "#ffd0b7" },
    { tint: "#073c34", solid: "#24b6a1", ink: "#b8eadf" },
    { tint: "#1b3452", solid: "#5294e6", ink: "#c3e1ff" },
    { tint: "#413003", solid: "#e7b643", ink: "#f1dcaf" },
    { tint: "#3b294e", solid: "#ae7ee2", ink: "#e8d3ff" },
  ],
};

type SlotRoles = Readonly<Record<string, keyof GeneratedAvatarHue | "white">>;

export const SLOT_ROLES: ReadonlyMap<string, SlotRoles> = new Map<string, SlotRoles>([
  ["Blobs", { background: "tint", blob: "solid" }],
  ["Glass", { background: "solid" }],
  ["Identicon", { background: "tint", row: "solid" }],
  ["Initials", { background: "solid", text: "white" }],
  ["Rings", { ring: "solid" }],
  ["Shape Grid", { background: "tint", shape: "solid" }],
  ["Shapes", { background: "tint", shape1: "solid", shape2: "ink", shape3: "solid" }],
  ["Thumbs", { background: "tint", shape: "solid" }],
]);
