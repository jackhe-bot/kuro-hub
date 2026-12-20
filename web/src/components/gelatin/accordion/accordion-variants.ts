import { tv } from "@/components/gelatin/styles/tv";
import { createContext } from "react";
import type { VariantProps } from "tailwind-variants/config";

export const accordionVariants = tv({
  slots: {
    root: "flex w-full flex-col",
    item: "",
    header: "flex",
    trigger: [
      "group/accordion-trigger flex flex-1 cursor-pointer items-start justify-between gap-4 text-start text-sm leading-5 font-medium outline-none select-none",
      "data-disabled:pointer-events-none data-disabled:opacity-50",
      "[&>svg]:pointer-events-none [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground [&>svg]:transition-[rotate,color] [&>svg]:duration-(--duration-panel) [&>svg]:ease-(--ease-panel) hover:[&>svg]:text-foreground data-open:[&>svg]:rotate-180",
    ],
    content: "text-sm leading-5",
    inner:
      "transition-opacity duration-(--duration-fade) ease-(--ease-fade) in-data-ending-style:opacity-0 in-data-starting-style:opacity-0",
  },
  variants: {
    variant: {
      default: {
        item: "border-b border-border last:border-b-0",
        trigger: "rounded-md py-4 hover:underline",
        content: "pt-0 pb-4",
      },
      contained: {
        root: "overflow-hidden rounded-xl border border-border bg-card",
        item: "border-b border-border last:border-b-0",
        trigger: "px-4 py-3",
        content: "px-4 pb-4",
      },
      separated: {
        root: "gap-2",
        item: "overflow-hidden rounded-xl border border-border bg-card",
        trigger: "px-4 py-3",
        content: "px-4 pb-4",
      },
      filled: {
        root: "gap-1",
        item: "overflow-hidden rounded-lg after:pointer-events-none after:absolute after:inset-0 after:-z-10 after:bg-foreground/6 after:opacity-0 after:transition-opacity after:duration-(--duration-panel) after:ease-(--ease-panel) data-open:after:opacity-100",
        trigger: "px-3 py-3",
        content: "px-3 pb-3",
      },
    },
    appearance: {
      default: {},
      native: {},
    },
  },
  compoundVariants: [
    {
      variant: ["contained", "separated", "filled"],
      className: {
        item: "relative isolate before:pointer-events-none before:absolute before:inset-0 before:-z-10 before:bg-foreground/6 before:opacity-0 before:transition-opacity before:duration-(--duration-fade) before:ease-(--ease-fade) has-[>[data-slot=accordion-header]>[data-slot=accordion-trigger]:active]:before:bg-foreground/10 has-[>[data-slot=accordion-header]>[data-slot=accordion-trigger]:active]:before:opacity-100 pointer-fine:has-[>[data-slot=accordion-header]>[data-slot=accordion-trigger]:hover]:before:opacity-100",
        trigger: "focus-visible:ring-inset",
      },
    },
    {
      variant: "default",
      appearance: "native",
      className: { root: "gap-2", item: "rounded-xl border-b-0 bg-muted px-4" },
    },
    {
      variant: "contained",
      appearance: "native",
      className: { root: "border-0 bg-muted" },
    },
    {
      variant: "separated",
      appearance: "native",
      className: { item: "border-0 bg-muted" },
    },
  ],
  defaultVariants: { variant: "default", appearance: "default" },
});

export type AccordionVariant = NonNullable<VariantProps<typeof accordionVariants>["variant"]>;

export const AccordionVariantContext = createContext<AccordionVariant>("default");
