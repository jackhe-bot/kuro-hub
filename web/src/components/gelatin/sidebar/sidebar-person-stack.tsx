"use client";

import { AvatarGroup } from "@/components/gelatin/avatar/avatar-group";
import { AvatarGroupCount } from "@/components/gelatin/avatar/avatar-group-count";
import { formatNumberKind } from "@/components/gelatin/format/number-kind";
import { usePageLocale } from "@/components/gelatin/hooks/use-page-locale";
import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import type { ComponentProps } from "react";

import { SidebarPersonAvatar } from "./sidebar-person-avatar";

type SidebarPersonStackProps = Omit<ComponentProps<typeof AvatarGroup>, "children"> &
  Readonly<{
    people: readonly Readonly<{ id?: string; name: string; imageUrl?: string }>[];
    label?: (names: string) => string;
    max?: number;
    overflow?: "count" | "hide";
  }>;

export function SidebarPersonStack({
  people,
  label,
  max = 3,
  overflow = "count",
  size = "xs",
  className,
  ...props
}: SidebarPersonStackProps) {
  const locale = usePageLocale(undefined, { fallback: "en-US" });
  const cut = people.length > max;
  const shown = cut ? people.slice(0, overflow === "count" ? max - 1 : max) : people;
  const more = overflow === "count" ? people.length - shown.length : 0;
  const names = people
    .map((person) => {
      return person.name;
    })
    .join(", ");
  return (
    <>
      <AvatarGroup
        data-part="sidebar-person-stack"
        size={size}
        className={(state) => {
          return cn("*:ring-sidebar", resolveClassName(className, state));
        }}
        {...props}
      >
        {shown.map((person) => {
          return (
            <SidebarPersonAvatar
              key={person.id ?? person.name}
              name={person.name}
              imageUrl={person.imageUrl}
            />
          );
        })}
        {}
        {more > 0 ? (
          <AvatarGroupCount aria-hidden>+{formatNumberKind(more, locale).text}</AvatarGroupCount>
        ) : null}
      </AvatarGroup>
      {label === undefined ? null : <span className="sr-only">{label(names)}</span>}
    </>
  );
}
