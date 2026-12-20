import { tv } from "@/components/gelatin/styles/tv";
import type { VariantProps } from "tailwind-variants/config";

export const dataListVariants = tv({
  base: [
    "@container/data-list flex w-full min-w-0 flex-col",
    "[&>[data-slot=data-list-item]]:flex",
    "[&>*>[data-slot=data-list-label]]:text-sm [&>*>[data-slot=data-list-label]]:leading-5 [&>*>[data-slot=data-list-label]]:text-muted-foreground",
    "[&>*>[data-slot=data-list-value]]:min-w-0 [&>*>[data-slot=data-list-value]]:text-sm [&>*>[data-slot=data-list-value]]:leading-5 [&>*>[data-slot=data-list-value]]:wrap-break-word [&>*>[data-slot=data-list-value]]:text-foreground",
  ],
  variants: {
    orientation: {
      horizontal: [
        "[&>[data-slot=data-list-item]]:items-baseline [&>[data-slot=data-list-item]]:gap-4",
        "@max-sm/data-list:[&>[data-slot=data-list-item]]:flex-col @max-sm/data-list:[&>[data-slot=data-list-item]]:items-start @max-sm/data-list:[&>[data-slot=data-list-item]]:gap-1",
        "[&>*>[data-slot=data-list-label]]:w-40 [&>*>[data-slot=data-list-label]]:shrink-0 @max-sm/data-list:[&>*>[data-slot=data-list-label]]:w-auto",
        "[&>*>[data-slot=data-list-value]]:flex-1 @max-sm/data-list:[&>*>[data-slot=data-list-value]]:self-stretch",
      ],
      vertical: [
        "[&>[data-slot=data-list-item]]:flex-col [&>[data-slot=data-list-item]]:items-start [&>[data-slot=data-list-item]]:gap-1",
        "[&>*>[data-slot=data-list-value]]:self-stretch",
      ],
    },
    divider: {
      true: "divide-y divide-border [&>[data-slot=data-list-item]]:py-3 [&>[data-slot=data-list-item]:first-child]:pt-0 [&>[data-slot=data-list-item]:last-child]:pb-0",
      false: "gap-3",
    },
    leader: { true: "", false: "" },
  },
  compoundVariants: [
    {
      orientation: "horizontal",
      leader: true,
      class: [
        "[&>[data-slot=data-list-item]]:gap-1.5 @max-sm/data-list:[&>[data-slot=data-list-item]]:flex-row @max-sm/data-list:[&>[data-slot=data-list-item]]:items-baseline @max-sm/data-list:[&>[data-slot=data-list-item]]:gap-1.5",
        "[&>*>[data-slot=data-list-label]]:flex [&>*>[data-slot=data-list-label]]:w-auto [&>*>[data-slot=data-list-label]]:min-w-0 [&>*>[data-slot=data-list-label]]:flex-1 [&>*>[data-slot=data-list-label]]:items-baseline [&>*>[data-slot=data-list-label]]:gap-1.5",
        "[&>*>[data-slot=data-list-label]]:after:min-w-4 [&>*>[data-slot=data-list-label]]:after:flex-1 [&>*>[data-slot=data-list-label]]:after:border-b [&>*>[data-slot=data-list-label]]:after:border-dotted [&>*>[data-slot=data-list-label]]:after:border-muted-foreground/60",
        "[&>*>[data-slot=data-list-value]]:flex-none [&>*>[data-slot=data-list-value]]:text-end [&>*>[data-slot=data-list-value]]:tabular-nums @max-sm/data-list:[&>*>[data-slot=data-list-value]]:self-auto",
      ],
    },
  ],
  defaultVariants: { orientation: "horizontal", divider: false, leader: false },
});

export type DataListVariants = VariantProps<typeof dataListVariants>;
