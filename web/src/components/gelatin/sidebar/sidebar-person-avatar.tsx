"use client";

import { Avatar } from "@/components/gelatin/avatar/avatar";
import { AvatarFallback } from "@/components/gelatin/avatar/avatar-fallback";
import { AvatarImage } from "@/components/gelatin/avatar/avatar-image";
import { PersonFace } from "@/components/gelatin/generated-avatar/person-face";
import type { ComponentProps, ReactNode } from "react";

type SidebarPersonAvatarProps = Omit<ComponentProps<typeof Avatar>, "children"> &
  Readonly<{
    children?: ReactNode;
    name: string;
    imageUrl?: string;
  }>;

export function SidebarPersonAvatar({
  name,
  imageUrl,
  children,
  ...props
}: SidebarPersonAvatarProps) {
  return (
    <Avatar data-part="sidebar-person-avatar" data-agent-hidden="" {...props}>
      {imageUrl === undefined ? null : <AvatarImage src={imageUrl} alt="" />}
      <AvatarFallback aria-hidden>
        <PersonFace name={name} />
      </AvatarFallback>
      {children}
    </Avatar>
  );
}
