"use client";

import { setRefs } from "@/components/gelatin/hooks/set-refs";
import { cssEase, ms, readMotionTokens } from "@/components/gelatin/styles/motion-tokens";
import type { ComponentProps } from "react";

type CodeBlockChunkProps = Omit<ComponentProps<"span">, "text" | "children"> & { text: string };

export const CodeBlockChunk = function CodeBlockChunk({
  text,
  ref,
  ...props
}: CodeBlockChunkProps) {
  return (
    <span
      data-slot="code-block-chunk"
      ref={(node: HTMLSpanElement | null) => {
        return setRefs(
          node,
          (element) => {
            if (element === null) {
              return undefined;
            }
            const tokens = readMotionTokens(element);
            const animation = element.animate(
              {
                color: [
                  "var(--code-muted, var(--color-muted-foreground))",
                  "var(--code-token, var(--color-foreground))",
                ],
                opacity: [0, 1],
              },
              { duration: ms(tokens.base), easing: cssEase(tokens.easePanel) },
            );
            return () => {
              animation.cancel();
            };
          },
          ref,
        );
      }}
      {...props}
    >
      {text}
    </span>
  );
};
