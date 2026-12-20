import { tv } from "./tv";

export const glass = tv({
  base: "",
  variants: {
    tone: {
      dark: "bg-[oklch(0.2_0.01_70/60%)] text-[oklch(0.99_0.004_75)] inset-ring inset-ring-[oklch(0.99_0.004_75/14%)] backdrop-blur-md",
      light:
        "bg-[oklch(0.99_0.004_75/72%)] text-[oklch(0.2_0.01_70)] inset-ring inset-ring-[oklch(0.2_0.01_70/6%)] backdrop-blur-md",
      clear:
        "bg-[oklch(0.99_0.004_75/12%)] text-[oklch(0.99_0.004_75)] inset-shadow-[0_1px_0_oklch(0.99_0.004_75/35%)] inset-ring inset-ring-[oklch(0.99_0.004_75/22%)] backdrop-blur-lg backdrop-brightness-[0.68] backdrop-saturate-150 text-shadow-[0_1px_2px_oklch(0.2_0.01_70/30%)]",
    },
    interactive: {
      true: "",
      false: "",
    },
  },
  compoundVariants: [
    {
      tone: "dark",
      interactive: true,
      class: "hover:bg-[oklch(0.2_0.01_70/72%)] active:bg-[oklch(0.2_0.01_70/80%)]",
    },
    {
      tone: "light",
      interactive: true,
      class: "hover:bg-[oklch(0.99_0.004_75/84%)] active:bg-[oklch(0.99_0.004_75/92%)]",
    },
    {
      tone: "clear",
      interactive: true,
      class: "hover:bg-[oklch(0.99_0.004_75/20%)] active:bg-[oklch(0.99_0.004_75/26%)]",
    },
  ],
  defaultVariants: { tone: "dark", interactive: false },
});

export type GlassTone = "dark" | "light" | "clear";
