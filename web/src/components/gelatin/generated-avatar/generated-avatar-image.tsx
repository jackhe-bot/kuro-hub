"use client";

import { Image } from "@/components/gelatin/image/image";

import { GeneratedAvatarFrame } from "./generated-avatar-frame";
import type { GeneratedAvatarPalette, GeneratedAvatarStyle } from "./generated-avatar-palette";
import {
  type GeneratedAvatarOptions,
  generatedAvatarStyleName,
  generatedAvatarUri,
} from "./generated-avatar-uri";
import { generatedAvatarImage } from "./generated-avatar-variants";

type GeneratedAvatarImageProps = {
  className?: string;
  seed: string;
  avatarStyle: GeneratedAvatarStyle;
  palette?: GeneratedAvatarPalette | null;
  options?: GeneratedAvatarOptions;
  alt?: string;
  delay?: number;
};

export function GeneratedAvatarImage({
  seed,
  avatarStyle,
  palette,
  options,
  alt = "",
  delay,
  className,
}: GeneratedAvatarImageProps) {
  const slots = generatedAvatarImage();
  const light =
    seed === ""
      ? null
      : generatedAvatarUri({ style: avatarStyle, seed, theme: "light", palette, options });
  const dark =
    seed === "" || palette === null
      ? null
      : generatedAvatarUri({ style: avatarStyle, seed, theme: "dark", palette, options });
  return (
    <GeneratedAvatarFrame
      faceKey={light === null ? null : `${generatedAvatarStyleName(avatarStyle)}\u0000${seed}`}
      delay={delay}
      className={className}
    >
      {light === null ? null : (
        <Image
          src={light}
          alt={alt}
          draggable={false}
          layout="fullWidth"
          loading="eager"
          fade={false}
          placeholder="none"
          className={slots.picture({ className: dark === null ? undefined : "dark:hidden" })}
        />
      )}
      {dark === null ? null : (
        <Image
          src={dark}
          alt={alt}
          draggable={false}
          layout="fullWidth"
          loading="eager"
          fade={false}
          placeholder="none"
          className={slots.picture({ className: "hidden dark:block" })}
        />
      )}
    </GeneratedAvatarFrame>
  );
}
