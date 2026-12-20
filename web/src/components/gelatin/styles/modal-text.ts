import { tv } from "./tv";

export const modalText = tv({
  slots: {
    header: "flex flex-col",
    footer: "flex gap-2",
    title: "text-foreground",
    description: "text-sm text-muted-foreground",
  },
  variants: {
    layout: {
      dialog: {
        header: "gap-2 text-center sm:text-start",
        footer: "flex-col-reverse sm:flex-row sm:justify-end",
        title: "text-lg leading-none font-semibold",
      },
      sheet: {
        header: "gap-1.5 p-4",
        footer: "mt-auto flex-col p-4",
        title: "font-semibold",
      },
    },
  },
  defaultVariants: { layout: "dialog" },
});
