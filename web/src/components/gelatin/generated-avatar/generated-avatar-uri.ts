import { Avatar, Style, type StyleOptions } from "@dicebear/core";
import { hashText } from "@/components/gelatin/format/seeded-random";

import {
  GENERATED_AVATAR_PALETTE,
  type GeneratedAvatarPalette,
  type GeneratedAvatarStyle,
  SLOT_ROLES,
} from "./generated-avatar-palette";

export type GeneratedAvatarOptions = Omit<StyleOptions, "seed">;

export function generatedAvatarStyleName(style: GeneratedAvatarStyle) {
  return style.meta?.source?.name ?? style.$id ?? "Avatar";
}

export function isFreeAvatarStyle(style: GeneratedAvatarStyle) {
  return style.meta?.license?.name === "CC0 1.0";
}

export function generatedAvatarHue(seed: string, count: number) {
  return hashText(seed) % count;
}

const styles = new WeakMap<GeneratedAvatarStyle, Style<GeneratedAvatarStyle>>();
const faces = new WeakMap<GeneratedAvatarStyle, Map<string, string>>();
const FACE_CACHE_SIZE = 512;

export type GeneratedAvatarInput = {
  style: GeneratedAvatarStyle;
  seed: string;
  theme: "light" | "dark";
  palette?: GeneratedAvatarPalette | null;
  options?: GeneratedAvatarOptions;
};

function colorOptions({
  style,
  seed,
  theme,
  palette = GENERATED_AVATAR_PALETTE,
}: GeneratedAvatarInput) {
  if (palette === null) {
    return {};
  }
  const hues = palette[theme];
  const hue = hues[generatedAvatarHue(seed, hues.length)];
  if (hue === undefined) {
    return {};
  }
  const roles = SLOT_ROLES.get(generatedAvatarStyleName(style)) ?? { background: "tint" };
  return Object.fromEntries(
    Object.entries(roles).map(([slot, role]) => {
      return [`${slot}Color`, [role === "white" ? "#ffffff" : hue[role]]];
    }),
  );
}

function styleOf(definition: GeneratedAvatarStyle) {
  const cached = styles.get(definition);
  if (cached !== undefined) {
    return cached;
  }
  try {
    const style = new Style(definition);
    styles.set(definition, style);
    return style;
  } catch (cause) {
    throw new Error(
      `Generated Avatar: "${generatedAvatarStyleName(definition)}" is not a DiceBear 10 style definition. Import one from @dicebear/styles, like \`import lorelei from "@dicebear/styles/lorelei.json"\`.`,
      { cause },
    );
  }
}

export function generatedAvatarUri(input: GeneratedAvatarInput) {
  const key = JSON.stringify([
    input.seed,
    input.theme,
    input.palette === undefined ? "default" : input.palette,
    input.options,
  ]);
  let cache = faces.get(input.style);
  if (cache === undefined) {
    cache = new Map();
    faces.set(input.style, cache);
  }
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const uri = new Avatar(styleOf(input.style), {
    ...colorOptions(input),
    ...input.options,
    seed: input.seed,
  }).toDataUri();
  if (cache.size >= FACE_CACHE_SIZE) {
    const oldest = cache.keys().next();
    if (oldest.done !== true) {
      cache.delete(oldest.value);
    }
  }
  cache.set(key, uri);
  return uri;
}
