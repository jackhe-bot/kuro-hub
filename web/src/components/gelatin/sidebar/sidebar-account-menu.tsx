"use client";

import { DropdownMenu } from "@/components/gelatin/dropdown-menu/dropdown-menu";
import { DropdownMenuGroup } from "@/components/gelatin/dropdown-menu/dropdown-menu-group";
import { DropdownMenuItem } from "@/components/gelatin/dropdown-menu/dropdown-menu-item";
import { DropdownMenuSeparator } from "@/components/gelatin/dropdown-menu/dropdown-menu-separator";
import { DropdownMenuShortcut } from "@/components/gelatin/dropdown-menu/dropdown-menu-shortcut";
import { DropdownMenuTrigger } from "@/components/gelatin/dropdown-menu/dropdown-menu-trigger";
import { useMessages } from "@/components/gelatin/controls/messages";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import {
  KeyboardIcon,
  QuestionIcon,
  SignOutIcon,
  SlidersHorizontalIcon,
  UserIcon,
} from "@phosphor-icons/react/ssr";
import type { ComponentProps, ReactNode } from "react";

import { SidebarAccountMenuContent } from "./sidebar-account-menu-content";
import { SidebarAccountMenuPerson } from "./sidebar-account-menu-person";
import type { SidebarAccountLinks, SidebarAccountPerson } from "./sidebar-account";
import { SidebarIdentityButton } from "./sidebar-identity-button";
import { SidebarMenuItem } from "./sidebar-menu-item";
import { SidebarMenu } from "./sidebar-menu";
import { sidebarMessages } from "./sidebar-messages";
import { SidebarPersonAvatar } from "./sidebar-person-avatar";
import { SidebarThemeMenu } from "./sidebar-theme-menu";

const sidebarAccountMenu = tv({
  slots: { root: "", face: "shrink-0", signOut: "rtl:-scale-x-100" },
  variants: {
    rail: { true: { root: "sidebar-fold-rail [--sidebar-fold-display:flex]" }, false: {} },
  },
  defaultVariants: { rail: false },
});

type SidebarAccountMenuProps = Omit<ComponentProps<typeof SidebarMenu>, "children"> &
  Readonly<{
    person: SidebarAccountPerson;
    links: SidebarAccountLinks;
    detail?: ReactNode;
    caret?: boolean;
    rail?: boolean;
  }>;

export function SidebarAccountMenu({
  person,
  links,
  detail,
  caret = false,
  rail = false,
  className: classNameProp,
  ...props
}: SidebarAccountMenuProps) {
  const messages = useMessages("sidebar", sidebarMessages);
  const slots = sidebarAccountMenu({ rail });
  return (
    <SidebarMenu
      data-part="sidebar-account-menu"
      className={slots.root({ className: resolveClassName(classNameProp, {}) })}
      {...props}
    >
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <SidebarIdentityButton
                name={person.name}
                detail={detail ?? person.email}
                detailDir={detail === undefined ? "ltr" : undefined}
                caret={caret ? "up-down" : undefined}
                aria-label={messages.account(person.name)}
              >
                <SidebarPersonAvatar
                  name={person.name}
                  imageUrl={person.imageUrl}
                  className={slots.face()}
                />
              </SidebarIdentityButton>
            }
          />
          <SidebarAccountMenuContent>
            <SidebarAccountMenuPerson
              name={person.name}
              email={person.email}
              imageUrl={person.imageUrl}
            />
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem value="profile" render={<a href={links.profile} />}>
                <UserIcon aria-hidden />
                {messages.profile}
              </DropdownMenuItem>
              <DropdownMenuItem value="preferences" render={<a href={links.preferences} />}>
                <SlidersHorizontalIcon aria-hidden />
                {messages.preferences}
              </DropdownMenuItem>
              <SidebarThemeMenu />
              {links.shortcuts === undefined ? null : (
                <DropdownMenuItem value="shortcuts" render={<a href={links.shortcuts} />}>
                  <KeyboardIcon aria-hidden />
                  {messages.shortcuts}
                  <DropdownMenuShortcut>?</DropdownMenuShortcut>
                </DropdownMenuItem>
              )}
              {links.help === undefined ? null : (
                <DropdownMenuItem value="help" render={<a href={links.help} />}>
                  <QuestionIcon aria-hidden />
                  {messages.help}
                </DropdownMenuItem>
              )}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              value="sign-out"
              variant="destructive"
              render={<a href={links.signOut} />}
            >
              <SignOutIcon aria-hidden className={slots.signOut()} />
              {messages.signOut}
            </DropdownMenuItem>
          </SidebarAccountMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
