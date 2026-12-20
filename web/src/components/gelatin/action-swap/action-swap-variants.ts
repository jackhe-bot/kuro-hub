import { tv } from "@/components/gelatin/styles/tv";

export const actionSwapVariants = tv({
  base: "[transition-duration:var(--duration-fade),var(--duration-fade),var(--duration-fade),var(--duration-fade),var(--duration-press),var(--duration-fade)]",
  variants: {
    size: {
      xs: "gap-1 px-2",
      sm: "gap-1.5 px-2.5",
      default: "gap-1.5 px-3.5",
      lg: "gap-2 px-4",
      xl: "gap-2 px-6",
      icon: "",
    },
    tone: {
      plain: "",
      pending: "opacity-85",
      done: "border-success-border bg-success/10 text-success-soft-foreground shadow-none hover:bg-success/15 hover:text-success-soft-foreground dark:border-success-border dark:bg-success/10 dark:hover:bg-success/15",
      error: "border-destructive-border bg-transparent shadow-none dark:border-destructive-border",
    },
  },
  defaultVariants: { size: "default", tone: "plain" },
});

export const actionSwapIconVariants = tv({
  slots: {
    root: "relative inline-grid shrink-0 place-items-center [&>*]:[grid-area:1/1]",
    enter: "grid place-items-center",
    leave:
      "pointer-events-none grid scale-70 place-items-center opacity-0 blur-xs transition-[scale,opacity,filter] duration-(--duration-fade) ease-(--ease-out-strong) starting:scale-100 starting:opacity-100 starting:blur-none",
  },
  variants: {
    swapped: {
      true: {
        enter:
          "transition-[scale,opacity,filter] duration-(--duration-indicator) ease-(--ease-out-strong) starting:scale-70 starting:opacity-0 starting:blur-xs",
      },
    },
    wipe: {
      true: {
        enter:
          "transition-[scale,opacity,filter,clip-path] [transition-duration:var(--duration-indicator),var(--duration-indicator),var(--duration-indicator),var(--duration-reveal)] [clip-path:inset(0)] starting:[clip-path:inset(0_100%_0_0)] rtl:starting:[clip-path:inset(0_0_0_100%)]",
      },
    },
  },
});
