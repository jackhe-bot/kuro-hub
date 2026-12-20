import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { renderElement, type PartProps } from "@ui-sdk/react/primitive";
import type { ReactNode } from "react";

import { CodeBlockRowContext } from "./code-block-context";

type CodeBlockHeaderProps = Omit<PartProps<"div">, "children"> & { children?: ReactNode };

export function CodeBlockHeader({ className, render, ...props }: CodeBlockHeaderProps) {
  return (
    <CodeBlockRowContext value>
      {renderElement(
        "div",
        {
          ...props,
          "data-slot": "code-block-header",
          className: cn(
            "flex h-10 shrink-0 items-center gap-2 border-b ps-3 pe-2 has-[[data-slot=tabs-list]]:ps-1 [&>svg]:shrink-0 [&>svg]:text-[color:var(--code-muted,var(--color-muted-foreground))] [&>svg:not([class*='size-'])]:size-4",
            resolveClassName(className, {}),
          ),
        },
        render,
      )}
    </CodeBlockRowContext>
  );
}
