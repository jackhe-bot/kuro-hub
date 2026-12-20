import { tv } from "./tv";

export const popupSearch = tv({
  slots: {
    wrapper: [
      "flex h-9 shrink-0 items-center gap-2 border-b border-border px-3",
      "mx-[calc(var(--popup-inset)*-1)] mt-[calc(var(--popup-inset)*-1)] mb-(--popup-inset) [--popup-inset:inherit]",
    ],
    icon: "size-4 shrink-0 opacity-50",
    input:
      "flex h-10 w-full bg-transparent py-3 text-sm outline-hidden placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50",
  },
});
