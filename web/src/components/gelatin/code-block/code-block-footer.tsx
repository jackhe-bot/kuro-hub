import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { renderElement, type PartProps } from "@ui-sdk/react/primitive";
import type { ReactNode } from "react";

import { CodeBlockRowContext } from "./code-block-context";

type CodeBlockFooterProps = Omit<PartProps<"div">, "children"> & { children?: ReactNode };

export function CodeBlockFooter({ className, render, ...props }: CodeBlockFooterProps) {
  return (
    <CodeBlockRowContext value>
      {renderElement(
        "div",
        {
          ...props,
          "data-slot": "code-block-footer",
          className: cn(
            "flex h-10 shrink-0 items-center gap-2 border-t ps-3 pe-2 text-xs text-[color:var(--code-muted,var(--color-muted-foreground))]",
            resolveClassName(className, {}),
          ),
        },
        render,
      )}
    </CodeBlockRowContext>
  );
}
