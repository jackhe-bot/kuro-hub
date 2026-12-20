import { tv } from "@/components/gelatin/styles/tv";

export const tabsReorderItem = tv({
  base: [
    "touch-manipulation data-dragging:opacity-35 data-dropping:opacity-35",
    "data-drag-preview:cursor-grabbing data-drag-preview:text-foreground data-drag-preview:opacity-100",
    "data-drag-preview:transition-[box-shadow,background-color,rotate] data-drag-preview:duration-(--duration-base) data-drag-preview:ease-(--ease-out-strong)",
  ],
  variants: {
    variant: {
      default: [
        "data-drag-preview:rounded-[8px] data-drag-preview:bg-card data-drag-preview:shadow-[0_0_0_1px_var(--border),0_10px_24px_oklch(0.2_0.006_60/18%),0_2px_6px_oklch(0.2_0.006_60/10%)] dark:data-drag-preview:bg-accent dark:data-drag-preview:shadow-[0_0_0_1px_oklch(1_0_0/12%),0_12px_28px_oklch(0_0_0/60%)]",
        "data-drag-preview:in-data-dropping:bg-transparent data-drag-preview:in-data-dropping:shadow-none data-drag-preview:starting:shadow-none",
      ],
      line: [
        "data-drag-preview:rounded-[8px] data-drag-preview:bg-card data-drag-preview:shadow-[0_0_0_1px_var(--border),0_10px_24px_oklch(0.2_0.006_60/18%),0_2px_6px_oklch(0.2_0.006_60/10%)] dark:data-drag-preview:bg-accent dark:data-drag-preview:shadow-[0_0_0_1px_oklch(1_0_0/12%),0_12px_28px_oklch(0_0_0/60%)]",
        "data-drag-preview:in-data-dropping:bg-transparent data-drag-preview:in-data-dropping:shadow-none data-drag-preview:starting:shadow-none",
        "data-drag-preview:before:hidden",
      ],
    },
  },
  defaultVariants: { variant: "default" },
});
