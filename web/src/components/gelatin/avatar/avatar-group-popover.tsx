"use client";

import { Popover } from "@/components/gelatin/popover/popover";
import { PopoverTrigger } from "@/components/gelatin/popover/popover-trigger";
import { useMessages } from "@/components/gelatin/controls/messages";
import { usePageLocale } from "@/components/gelatin/hooks/use-page-locale";
import { numberFormatter } from "@ui-sdk/core/number";
import { type ComponentProps, type ReactNode, use } from "react";

import { AvatarGroupContext, AvatarGroupPopoverContext } from "./avatar-context";
import { avatarMessages } from "./avatar-messages";
import { avatarVariants } from "./avatar-variants";

type AvatarGroupPopoverProps = Omit<ComponentProps<typeof Popover>, "children"> &
  Readonly<{
    count: number;
    label?: string;
    children: ReactNode;
  }>;

export function AvatarGroupPopover({ count, label, children, ...props }: AvatarGroupPopoverProps) {
  const messages = useMessages("avatar", avatarMessages);
  const group = use(AvatarGroupContext);
  const locale = usePageLocale();
  const formats = {
    short: numberFormatter(locale, { notation: "compact" }),
    full: numberFormatter(locale),
  };
  const name = label ?? messages.more(formats.full.format(count));
  return (
    <Popover {...props}>
      <PopoverTrigger
        data-part="avatar-group-count"
        aria-label={name}
        className={avatarVariants({
          size: group?.size ?? "default",
          rounded: group?.rounded ?? "full",
        }).count()}
      >
        +{formats.short.format(count)}
      </PopoverTrigger>
      <AvatarGroupPopoverContext value={name}>{children}</AvatarGroupPopoverContext>
    </Popover>
  );
}
