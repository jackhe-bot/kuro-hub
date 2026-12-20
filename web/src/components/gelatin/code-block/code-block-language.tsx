import { languageLabel } from "@/components/gelatin/code/highlighter";
import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { renderElement, type PartProps } from "@ui-sdk/react/primitive";

type CodeBlockLanguageProps = PartProps<"span"> & {
  lang?: string;
};

export function CodeBlockLanguage({
  lang,
  className,
  children,
  render,
  ...props
}: CodeBlockLanguageProps) {
  return renderElement(
    "span",
    {
      ...props,
      "data-slot": "code-block-language",
      className: cn(
        "shrink-0 pe-1 font-mono text-xs font-normal text-[color:var(--code-muted,var(--color-muted-foreground))]",
        resolveClassName(className, {}),
      ),
      children: children ?? (lang === undefined ? undefined : languageLabel(lang)),
    },
    render,
  );
}
