import { tv } from "./tv";

export const dataColor = tv({
  variants: {
    color: {
      "chart-1": "bg-chart-1",
      "chart-2": "bg-chart-2",
      "chart-3": "bg-chart-3",
      "chart-4": "bg-chart-4",
      "chart-5": "bg-chart-5",
      "chart-6": "bg-chart-6",
      "chart-7": "bg-chart-7",
      "chart-8": "bg-chart-8",
      "hue-1": "bg-(--hue-1)",
      "hue-2": "bg-(--hue-2)",
      "hue-3": "bg-(--hue-3)",
      "hue-4": "bg-(--hue-4)",
      "hue-5": "bg-(--hue-5)",
      "hue-6": "bg-(--hue-6)",
      "hue-7": "bg-(--hue-7)",
      "hue-8": "bg-(--hue-8)",
      other: "bg-muted-foreground/40",
      success: "bg-success",
      warning: "bg-warning",
      destructive: "bg-destructive",
    },
  },
});

export type DataColor = keyof typeof dataColor.variants.color;
