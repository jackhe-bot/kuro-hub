import { codeOnTint } from "@/components/gelatin/styles/code-palette";
import { tv } from "@/components/gelatin/styles/tv";

export const codeBlockEndStrip = tv({
  base: "flex shrink-0 items-center gap-1",
  variants: {
    float: {
      true: "absolute end-0 top-0 z-10 h-11 bg-[linear-gradient(to_right,transparent,var(--code-block-strip)_16px)] ps-4 pe-1.5 [--code-block-strip:var(--code-background,color-mix(in_oklab,var(--color-muted)_55%,var(--color-card)))]",
      false: "ms-auto",
    },
  },
  defaultVariants: { float: false },
});

export const codeBlockLine = tv({
  slots: {
    line: "inline-flex w-max min-w-full gap-4 px-4 align-top no-underline group-data-wrap/code-block:w-full first:pe-(--code-block-copy-room,--spacing(4))",
    number:
      "min-w-(--code-block-gutter) shrink-0 text-end text-[color:var(--code-muted,var(--color-muted-foreground))] tabular-nums select-none",
    sign: "-ms-2 w-2 shrink-0 select-none",
    prompt: "shrink-0 text-[color:var(--code-muted,var(--color-muted-foreground))] select-none",
    code: "group-data-wrap/code-block:min-w-0 group-data-wrap/code-block:flex-1 group-data-wrap/code-block:wrap-anywhere group-data-wrap/code-block:whitespace-pre-wrap",
  },
  variants: {
    mark: {
      none: {},
      highlight: { line: ["bg-foreground/8", codeOnTint()], number: "text-foreground" },
      inserted: {
        line: ["bg-success/12", codeOnTint()],
        sign: "text-success",
        number: "text-foreground",
      },
      deleted: {
        line: ["bg-destructive/12", codeOnTint()],
        sign: "text-destructive",
        number: "text-foreground",
      },
      error: { line: ["bg-destructive/12", codeOnTint()], number: "text-foreground" },
      warning: { line: ["bg-warning/14", codeOnTint()], number: "text-foreground" },
    },
    focused: {
      true: {
        line: "border-s-2 border-foreground ps-3.5",
        number: "text-foreground",
      },
    },
  },
  compoundVariants: [
    { mark: "none", focused: true, class: { line: ["bg-foreground/8", codeOnTint()] } },
  ],
  defaultVariants: { mark: "none" },
});
