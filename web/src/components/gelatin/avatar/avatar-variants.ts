import { focusOutline } from "@/components/gelatin/styles/focus-ring";
import { tv } from "@/components/gelatin/styles/tv";
import type { VariantProps } from "tailwind-variants/config";

export const avatarVariants = tv({
  slots: {
    root: "group/avatar relative isolate inline-flex shrink-0 items-center justify-center bg-muted align-middle select-none after:pointer-events-none after:absolute after:inset-0 after:z-2 after:inset-ring after:inset-ring-foreground/10",
    image: [
      "absolute inset-0 z-1 size-full object-cover",
      "transition-opacity duration-(--duration-fade) ease-(--ease-fade)",
      "not-data-[loading-status=loaded]:not-data-inline-src:opacity-0 data-[loading-status=error]:hidden",
      "data-inline-src:size-full! data-inline-src:opacity-100!",
    ],
    fallback:
      "flex size-full items-center justify-center overflow-hidden bg-muted font-medium text-muted-foreground",
    badge:
      "absolute end-0 bottom-0 z-3 inline-flex items-center justify-center rounded-full ring-2 ring-background select-none",
    count: [
      focusOutline(),
      "hit-area relative isolate inline-flex shrink-0 items-center justify-center bg-muted font-medium text-muted-foreground tabular-nums ring-2 ring-background outline-none select-none",
      "[button&]:cursor-pointer [button&]:before:pointer-events-none [button&]:before:absolute [button&]:before:inset-0 [button&]:before:-z-1 [button&]:before:bg-foreground/6 [button&]:before:opacity-0",
      "[button&]:before:transition-opacity [button&]:before:duration-(--duration-fade) [button&]:before:ease-(--ease-fade) [button&]:hover:before:opacity-100 [button&]:active:before:bg-foreground/10 [button&]:active:before:opacity-100 [button&]:data-open:before:opacity-100",
    ],
  },
  variants: {
    size: {
      xs: {
        root: "size-5 text-xs",
        fallback: "text-xs [&_svg:not([class*='size-'])]:size-3",
        badge: "size-1.5 [&_svg]:hidden",
        count: "size-5 text-xs",
      },
      sm: {
        root: "size-6 text-xs",
        fallback: "text-xs [&_svg:not([class*='size-'])]:size-3",
        badge: "size-2 [&_svg]:hidden",
        count: "size-6 text-xs",
      },
      default: {
        root: "size-8 text-sm",
        fallback: "text-sm [&_svg:not([class*='size-'])]:size-4",
        badge: "size-2.5 [&_svg:not([class*='size-'])]:size-2",
        count: "size-8 text-sm",
      },
      lg: {
        root: "size-10 text-sm",
        fallback: "text-sm [&_svg:not([class*='size-'])]:size-4",
        badge: "size-3 [&_svg:not([class*='size-'])]:size-2",
        count: "size-10 text-sm",
      },
      xl: {
        root: "size-12 text-base",
        fallback: "text-base [&_svg:not([class*='size-'])]:size-5",
        badge: "size-3.5 [&_svg:not([class*='size-'])]:size-2.5",
        count: "size-12 text-base",
      },
    },
    rounded: {
      full: {
        root: "rounded-full after:rounded-full",
        image: "rounded-full",
        fallback: "rounded-full",
        count: "rounded-full before:rounded-full",
      },
      default: {},
    },
    inset: {
      true: { root: "after:inset-ring-border", image: "p-0.5" },
      false: {},
    },
  },
  compoundVariants: [
    {
      rounded: "default",
      size: ["xs", "sm"],
      className: {
        root: "rounded-sm after:rounded-sm",
        image: "rounded-sm",
        fallback: "rounded-sm",
        count: "rounded-sm before:rounded-sm",
      },
    },
    {
      rounded: "default",
      size: "default",
      className: {
        root: "rounded-md after:rounded-md",
        image: "rounded-md",
        fallback: "rounded-md",
        count: "rounded-md before:rounded-md",
      },
    },
    {
      rounded: "default",
      size: "lg",
      className: {
        root: "rounded-lg after:rounded-lg",
        image: "rounded-lg",
        fallback: "rounded-lg",
        count: "rounded-lg before:rounded-lg",
      },
    },
    {
      rounded: "default",
      size: "xl",
      className: {
        root: "rounded-xl after:rounded-xl",
        image: "rounded-xl",
        fallback: "rounded-xl",
        count: "rounded-xl before:rounded-xl",
      },
    },
  ],
  defaultVariants: { size: "default", rounded: "full", inset: false },
});

export type AvatarSize = NonNullable<VariantProps<typeof avatarVariants>["size"]>;
export type AvatarRounded = NonNullable<VariantProps<typeof avatarVariants>["rounded"]>;

export const avatarBadgeVariants = tv({
  variants: {
    status: {
      default: "bg-primary text-primary-foreground",
      online: "bg-success text-success-foreground",
      away: "bg-warning text-warning-foreground",
      busy: "bg-destructive text-destructive-foreground",
      offline: "bg-muted-foreground text-background",
    },
  },
  defaultVariants: { status: "default" },
});

export const avatarGroupVariants = tv({
  base: "flex items-center *:data-[slot=avatar]:ring-2 *:data-[slot=avatar]:ring-background",
  variants: {
    size: {
      xs: "*:not-first:-ms-1.25 *:not-last:**:data-[slot=avatar-fallback]:pe-1.75",
      sm: "*:not-first:-ms-1.5 *:not-last:**:data-[slot=avatar-fallback]:pe-2",
      default: "*:not-first:-ms-2 *:not-last:**:data-[slot=avatar-fallback]:pe-2.5",
      lg: "*:not-first:-ms-2 *:not-last:**:data-[slot=avatar-fallback]:pe-2.5",
      xl: "*:not-first:-ms-3 *:not-last:**:data-[slot=avatar-fallback]:pe-3.5",
    },
  },
  defaultVariants: { size: "default" },
});
