import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type CommandFooterProps = PartProps<"div">;

export function CommandFooter({ className, render, ...props }: CommandFooterProps) {
  return renderElement(
    "div",
    {
      "data-slot": "command-footer",
      className: cn(
        "flex min-w-0 items-center gap-4 border-t border-border px-3 py-2 text-xs text-muted-foreground pointer-coarse:hidden",
        "*:inline-flex *:items-center *:gap-1.5 *:whitespace-nowrap *:last:ms-auto",
        resolveClassName(className, {}),
      ),
      ...props,
    },
    render,
  );
}
