import { tv } from "./tv";

export const codePalette = tv({
  variants: {
    palette: {
      inherit: "",
      ink: "[--code-attr:var(--color-foreground)] [--code-command:var(--color-foreground)] [--code-comment:var(--color-muted-foreground)] [--code-deleted:var(--color-destructive-soft-foreground)] [--code-function:var(--color-foreground)] [--code-heading:var(--color-foreground)] [--code-inline-code:color-mix(in_oklab,var(--color-foreground)_70%,transparent)] [--code-inserted:var(--color-success-soft-foreground)] [--code-keyword:var(--color-foreground)] [--code-link:color-mix(in_oklab,var(--color-foreground)_70%,transparent)] [--code-literal:color-mix(in_oklab,var(--color-foreground)_70%,transparent)] [--code-meta:var(--color-muted-foreground)] [--code-muted:var(--color-muted-foreground)] [--code-number:color-mix(in_oklab,var(--color-foreground)_70%,transparent)] [--code-operator:color-mix(in_oklab,var(--color-foreground)_64%,transparent)] [--code-property:var(--color-foreground)] [--code-selector:var(--color-foreground)] [--code-string:color-mix(in_oklab,var(--color-foreground)_70%,transparent)] [--code-strong:600] [--code-tag:var(--color-foreground)] [--code-token:var(--color-foreground)] [--code-type:var(--color-foreground)] [--code-variable:var(--color-foreground)]",
      color:
        "[--code-attr:var(--color-foreground)] [--code-color-function:light-dark(oklch(0.52_0.15_40),oklch(0.78_0.12_45))] [--code-color-keyword:light-dark(oklch(0.48_0.17_262),oklch(0.78_0.12_262))] [--code-color-number:light-dark(oklch(0.552_0.12_69.5),oklch(0.82_0.13_80))] [--code-color-string:light-dark(oklch(0.5_0.12_150),oklch(0.8_0.13_150))] [--code-color-type:light-dark(oklch(0.5_0.09_200),oklch(0.8_0.08_200))] [--code-command:var(--code-color-keyword)] [--code-comment:var(--color-muted-foreground)] [--code-deleted:var(--color-destructive-soft-foreground)] [--code-function:var(--code-color-function)] [--code-heading:var(--code-color-keyword)] [--code-inline-code:var(--code-color-string)] [--code-inserted:var(--color-success-soft-foreground)] [--code-keyword:var(--code-color-keyword)] [--code-link:var(--code-color-string)] [--code-literal:var(--code-color-number)] [--code-meta:var(--color-muted-foreground)] [--code-muted:var(--color-muted-foreground)] [--code-number:var(--code-color-number)] [--code-operator:color-mix(in_oklab,var(--color-foreground)_64%,transparent)] [--code-property:var(--color-foreground)] [--code-selector:var(--code-color-type)] [--code-string:var(--code-color-string)] [--code-strong:400] [--code-tag:var(--code-color-type)] [--code-token:var(--color-foreground)] [--code-type:var(--code-color-type)] [--code-variable:var(--color-foreground)]",
      theme:
        "[--code-attr:var(--th-attr,var(--color-foreground))] [--code-background:var(--th-background,var(--color-background))] [--code-command:var(--th-command,var(--color-foreground))] [--code-comment:var(--th-comment,var(--color-muted-foreground))] [--code-deleted:var(--th-deleted,var(--color-destructive-soft-foreground))] [--code-function:var(--th-function,var(--color-foreground))] [--code-heading:var(--th-heading,var(--color-foreground))] [--code-inline-code:var(--th-code-inline,var(--color-foreground))] [--code-inserted:var(--th-inserted,var(--color-success-soft-foreground))] [--code-keyword:var(--th-keyword,var(--color-foreground))] [--code-link:var(--th-link,var(--color-foreground))] [--code-literal:var(--th-literal,var(--color-foreground))] [--code-meta:var(--th-meta,var(--color-muted-foreground))] [--code-muted:var(--th-comment,var(--color-muted-foreground))] [--code-number:var(--th-number,var(--color-foreground))] [--code-operator:var(--th-operator,var(--color-foreground))] [--code-property:var(--th-property,var(--color-foreground))] [--code-selector:var(--th-selector,var(--color-foreground))] [--code-string:var(--th-string,var(--color-foreground))] [--code-strong:400] [--code-tag:var(--th-tag,var(--color-foreground))] [--code-token:var(--th-token,var(--color-foreground))] [--code-type:var(--th-type,var(--color-foreground))] [--code-variable:var(--th-variable,var(--color-foreground))]",
    },
  },
  defaultVariants: { palette: "ink" },
});

export const codeToken = tv({
  variants: {
    token: {
      token: "text-[color:var(--code-token,var(--color-foreground))]",
      attr: "text-[color:var(--code-attr,var(--color-foreground))]",
      "code-inline": "text-[color:var(--code-inline-code,var(--color-foreground))]",
      command:
        "[font-weight:var(--code-strong,600)] text-[color:var(--code-command,var(--color-foreground))]",
      comment: "text-[color:var(--code-comment,var(--color-muted-foreground))] italic",
      deleted: "text-[color:var(--code-deleted,var(--color-destructive))]",
      function: "text-[color:var(--code-function,var(--color-foreground))]",
      heading:
        "[font-weight:var(--code-strong,600)] text-[color:var(--code-heading,var(--color-foreground))]",
      inserted: "text-[color:var(--code-inserted,var(--color-success))]",
      keyword:
        "[font-weight:var(--code-strong,600)] text-[color:var(--code-keyword,var(--color-foreground))]",
      link: "text-[color:var(--code-link,var(--color-foreground))]",
      literal: "text-[color:var(--code-literal,var(--color-foreground))]",
      meta: "text-[color:var(--code-meta,var(--color-muted-foreground))] italic",
      number: "text-[color:var(--code-number,var(--color-foreground))]",
      operator: "text-[color:var(--code-operator,var(--color-foreground))]",
      property: "text-[color:var(--code-property,var(--color-foreground))]",
      selector:
        "[font-weight:var(--code-strong,600)] text-[color:var(--code-selector,var(--color-foreground))]",
      string: "text-[color:var(--code-string,var(--color-foreground))]",
      tag: "[font-weight:var(--code-strong,600)] text-[color:var(--code-tag,var(--color-foreground))]",
      type: "text-[color:var(--code-type,var(--color-foreground))]",
      variable: "text-[color:var(--code-variable,var(--color-foreground))]",
      muted: "text-[color:var(--code-muted,var(--color-muted-foreground))]",
    },
  },
});

export type CodeTokenName = keyof typeof codeToken.variants.token;

export function isCodeTokenName(name: string): name is CodeTokenName {
  return Object.hasOwn(codeToken.variants.token, name);
}

export const codeSurface = tv({
  base: "bg-[color:var(--code-background,color-mix(in_oklab,var(--color-muted)_55%,var(--color-card)))] font-mono text-[0.8125rem] leading-5 text-[color:var(--code-token,var(--color-foreground))]",
});

export const codeOnTint = tv({
  base: "[--code-comment:color-mix(in_oklab,var(--color-foreground)_70%,transparent)] [--code-meta:color-mix(in_oklab,var(--color-foreground)_70%,transparent)]",
});
