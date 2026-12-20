"use client";

import { Avatar } from "@/components/gelatin/avatar/avatar";
import { AvatarFallback } from "@/components/gelatin/avatar/avatar-fallback";
import { UserIcon } from "@phosphor-icons/react/ssr";
import type { ComponentProps, ReactNode } from "react";

import { GeneratedAvatarImage } from "./generated-avatar-image";
import type { GeneratedAvatarPalette, GeneratedAvatarStyle } from "./generated-avatar-palette";
import type { GeneratedAvatarOptions } from "./generated-avatar-uri";

type GeneratedAvatarProps = Omit<ComponentProps<typeof Avatar>, "children"> & {
  seed: string;
  avatarStyle: GeneratedAvatarStyle;
  palette?: GeneratedAvatarPalette | null;
  options?: GeneratedAvatarOptions;
  delay?: number;
  name?: string;
  children?: ReactNode;
};

export function GeneratedAvatar({
  seed,
  avatarStyle,
  palette,
  options,
  delay,
  name,
  children,
  ...props
}: GeneratedAvatarProps) {
  return (
    <Avatar
      data-part="generated-avatar"
      aria-label={name}
      aria-hidden={name === undefined && children === undefined ? true : undefined}
      {...props}
    >
      {}
      {seed === "" ? (
        <AvatarFallback>
          <UserIcon aria-hidden className="size-1/2" />
        </AvatarFallback>
      ) : null}
      <GeneratedAvatarImage
        seed={seed}
        avatarStyle={avatarStyle}
        palette={palette}
        options={options}
        delay={delay}
      />
      {children}
    </Avatar>
  );
}
