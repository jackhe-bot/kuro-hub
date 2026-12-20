"use client";

import { createPartRegistry } from "@/components/gelatin/hooks/part-registry";
import { useControllableState } from "@/components/gelatin/hooks/use-controllable-state";
import { useKeyChanged } from "@/components/gelatin/hooks/use-key-changed";
import { useOnce } from "@/components/gelatin/hooks/use-once";
import { codePalette } from "@/components/gelatin/styles/code-palette";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { renderElement, type PartProps } from "@ui-sdk/react/primitive";
import type { VariantProps } from "tailwind-variants/config";

import {
  type CodeBlockInterrupt,
  CodeBlockRegistryContext,
  type CodeBlockSource,
  CodeBlockStreamContext,
  CodeBlockWrapContext,
} from "./code-block-context";

const codeBlock = tv({
  extend: codePalette,
  base: [
    "group/code-block relative flex min-w-0 flex-col overflow-hidden bg-[color:var(--code-background,color-mix(in_oklab,var(--color-muted)_55%,var(--color-card)))] text-[color:var(--code-token,var(--color-foreground))]",
    "has-[[data-slot=code-block-copy-float]]:[--code-block-copy-room:--spacing(12)] has-[>[data-slot=code-block-actions][data-float]]:[--code-block-copy-room:--spacing(19)]",
    "transition-[border-color,box-shadow] duration-(--duration-hover) ease-(--ease-hover) has-[[data-slot=code-editor][data-focused]]:border-ring has-[[data-slot=code-editor][data-focused]]:ring-3 has-[[data-slot=code-editor][data-focused]]:ring-ring/50 has-[[data-slot=code-editor][data-invalid]]:border-destructive has-[[data-slot=code-editor][data-invalid]]:ring-3 has-[[data-slot=code-editor][data-invalid]]:ring-destructive/20 dark:has-[[data-slot=code-editor][data-invalid]]:ring-destructive/40",
  ],
  variants: {
    variant: {
      framed: "rounded-xl border",
      plain: "rounded-none",
    },
    cutOff: { true: "border-destructive/40" },
  },
  defaultVariants: { variant: "framed" },
});

type CodeBlockProps = PartProps<"figure"> &
  VariantProps<typeof codeBlock> & {
    wrap?: boolean;
    defaultWrap?: boolean;
    onWrapChange?: (wrap: boolean) => void;
    streaming?: boolean;
    interrupted?: CodeBlockInterrupt;
  };

export function CodeBlock({
  palette,
  variant,
  wrap: wrapProp,
  defaultWrap = false,
  onWrapChange,
  streaming = false,
  interrupted,
  className,
  render,
  ...props
}: CodeBlockProps) {
  const [wrap, setWrap] = useControllableState(wrapProp, defaultWrap, onWrapChange);
  const streamChanged = useKeyChanged(String(streaming));
  const streamed = streamChanged || streaming;
  const shownInterrupt = streaming ? undefined : interrupted;
  const stream = { streaming, streamed, interrupted: shownInterrupt };
  const wrapState = { wrap, setWrap };
  const registry = useOnce(() => createPartRegistry<CodeBlockSource>({ order: "mount" }));
  return (
    <CodeBlockRegistryContext value={registry}>
      <CodeBlockStreamContext value={stream}>
        <CodeBlockWrapContext value={wrapState}>
          {renderElement(
            "figure",
            {
              ...props,
              "data-slot": "code-block",
              "data-palette": palette ?? "ink",
              "data-variant": variant ?? "framed",
              "data-wrap": wrap ? "" : undefined,
              "data-streaming": streaming ? "" : undefined,
              "data-interrupted": shownInterrupt,
              className: codeBlock({
                palette,
                variant,
                cutOff: shownInterrupt === "cut-off",
                className: resolveClassName(className, {}),
              }),
            },
            render,
          )}
        </CodeBlockWrapContext>
      </CodeBlockStreamContext>
    </CodeBlockRegistryContext>
  );
}
