"use client";

import {
  highlightNodes,
  isLanguageLoaded,
  languageLabel,
  useHighlightLanguage,
} from "@/components/gelatin/code/highlighter";
import { ScrollBar } from "@/components/gelatin/scroll-area/scroll-bar";
import { useMessages } from "@/components/gelatin/controls/messages";
import { useControllableState } from "@/components/gelatin/hooks/use-controllable-state";
import { useKeyChanged } from "@/components/gelatin/hooks/use-key-changed";
import { useKeyedOnce } from "@/components/gelatin/hooks/use-keyed-once";
import { type StreamReveal, useStreamPace } from "@/components/gelatin/hooks/use-stream-pace";
import { focusOutline } from "@/components/gelatin/styles/focus-ring";
import { tv } from "@/components/gelatin/styles/tv";
import { ScrollArea, ScrollAreaContent, ScrollAreaViewport } from "@ui-sdk/react/scroll-area";
import { type CSSProperties, use, useState, type ComponentProps } from "react";

import {
  CodeBlockStreamContext,
  shownCodeOf,
  useCodeBlockRegistry,
  codeBlockSourceRef,
} from "./code-block-context";
import { CodeBlockFoldContent } from "./code-block-fold-content";
import { CodeBlockFold } from "./code-block-fold";
import { CodeBlockHighlightedLines } from "./code-block-highlighted-lines";
import {
  type CodeBlockLines,
  type CodeBlockMark,
  type CodeBlockNumbers,
  lineDecorations,
  markForLine,
  widestNumber,
} from "./code-block-lines";
import { codeBlockMessages } from "./code-block-messages";
import { CodeBlockNote } from "./code-block-note";
import { CodeBlockStreamingLines } from "./code-block-streaming-lines";

const codeBlockContent = tv({
  slots: {
    root: "relative flex min-h-0 min-w-0 flex-col",
    scroll: "relative min-h-0 min-w-0",
    viewport: [
      "overscroll-x-contain rounded-[inherit] scroll-fade-x outline-none scroll-fade-6 pointer-fine:overscroll-x-none",
      focusOutline(),
      "focus-visible:ring-inset",
    ],
    content: "min-w-fit",
    pre: "py-3 font-mono text-[0.8125rem] leading-5 whitespace-pre group-data-wrap/code-block:whitespace-pre-wrap",
  },
  variants: {
    settle: {
      true: {
        pre: "[&_[data-token]]:transition-colors [&_[data-token]]:duration-(--duration-hover) [&_[data-token]]:ease-(--ease-hover) [&_[data-token]]:starting:text-[color:var(--code-token,var(--color-foreground))]",
      },
    },
  },
});

type CodeBlockContentProps = Omit<
  ComponentProps<"div">,
  | "code"
  | "lang"
  | "lineNumbers"
  | "startLine"
  | "numbers"
  | "marks"
  | "focus"
  | "words"
  | "ranges"
  | "prompt"
  | "maxLines"
  | "expanded"
  | "defaultExpanded"
  | "onExpandedChange"
  | "reveal"
  | "aria-label"
  | "className"
  | "children"
> & {
  code: string;
  lang?: string;
  lineNumbers?: boolean;
  startLine?: number;
  numbers?: CodeBlockNumbers;
  marks?: ReadonlyArray<{ lines: CodeBlockLines; mark: CodeBlockMark }>;
  focus?: ReadonlyArray<CodeBlockLines>;
  words?: ReadonlyArray<string>;
  ranges?: ReadonlyArray<readonly [start: number, end: number]>;
  prompt?: string;
  maxLines?: number;
  expanded?: boolean;
  defaultExpanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  reveal?: StreamReveal;
  "aria-label"?: string;
  className?: string;
};

export function CodeBlockContent({
  code,
  lang,
  lineNumbers,
  startLine = 1,
  numbers,
  marks,
  focus,
  words,
  ranges,
  prompt,
  maxLines,
  expanded: expandedProp,
  defaultExpanded = false,
  onExpandedChange,
  reveal = "word",
  "aria-label": ariaLabel,
  className,
  ...props
}: CodeBlockContentProps) {
  useHighlightLanguage(lang);
  const { streaming, streamed } = use(CodeBlockStreamContext);
  const messages = useMessages("codeBlock", codeBlockMessages);
  const { live, shown, source } = useShownCode(code, reveal);

  const decorated = useStableValue({ marks, focus, words, ranges, startLine });
  const ready = isLanguageLoaded(lang) ? lang : undefined;
  const nodes = live
    ? []
    : highlightNodes(shown, ready, {
        lines: true,
        decorations: lineDecorations(shown, decorated),
      });

  const lineCount = shown.split("\n").length;
  const { showNumbers, numberColumns, hasSigns, style } = gutterOf({
    lineNumbers,
    lineCount,
    numbers,
    marks,
    startLine,
  });

  const { onExpandedChange: handleExpandedChange, ...fold } = useFold({
    expanded: expandedProp,
    defaultExpanded,
    onExpandedChange,
    streaming,
    foldable: !live && maxLines !== undefined && lineCount > maxLines,
  });
  const drawn =
    fold.foldable && !fold.opened && maxLines !== undefined
      ? drawnNodes(nodes, maxLines + 1)
      : nodes;

  const slots = codeBlockContent({ settle: streamed && !live });
  return (
    <div data-slot="code-block-content" className={slots.root()} {...props}>
      <CodeBlockFold
        enabled={fold.foldable}
        maxLines={maxLines ?? 0}
        lineCount={lineCount}
        open={fold.expanded}
        onOpenChange={handleExpandedChange}
      >
        <ScrollArea dir="ltr" className={slots.scroll({ className })}>
          <ScrollAreaViewport
            ref={source}
            render={<section />}
            aria-label={ariaLabel ?? messages.region(languageLabel(lang))}
            className={slots.viewport()}
          >
            <ScrollAreaContent className={slots.content()}>
              <CodeBlockFoldContent enabled={fold.foldable}>
                <pre
                  data-slot="code-block-pre"
                  data-streaming={live ? "" : undefined}
                  aria-busy={live || undefined}
                  dir="ltr"
                  className={slots.pre()}
                  style={style}
                >
                  <code data-lang={lang}>
                    {live ? (
                      <CodeBlockStreamingLines
                        code={shown}
                        startLine={startLine}
                        markOfLine={(number) => {
                          return markForLine(marks, number);
                        }}
                        numbers={numbers}
                        numberColumns={numberColumns}
                        showNumbers={showNumbers}
                        signs={hasSigns}
                        prompt={prompt}
                      />
                    ) : (
                      <CodeBlockHighlightedLines
                        nodes={drawn}
                        startLine={startLine}
                        showNumbers={showNumbers}
                        numbers={numbers}
                        numberColumns={numberColumns}
                        hasSigns={hasSigns}
                        prompt={prompt}
                      />
                    )}
                  </code>
                </pre>
              </CodeBlockFoldContent>
            </ScrollAreaContent>
          </ScrollAreaViewport>
          <ScrollBar orientation="horizontal" />
        </ScrollArea>
      </CodeBlockFold>
      <CodeBlockNote />
    </div>
  );
}

function gutterOf({
  lineNumbers,
  lineCount,
  numbers,
  marks,
  startLine,
}: {
  lineNumbers: boolean | undefined;
  lineCount: number;
  numbers: CodeBlockNumbers | undefined;
  marks: ReadonlyArray<{ lines: CodeBlockLines; mark: CodeBlockMark }> | undefined;
  startLine: number;
}) {
  const style: CSSProperties & Record<"--code-block-gutter", string> = {
    "--code-block-gutter": `${String(widestNumber(startLine, lineCount, numbers)).length}ch`,
  };
  return {
    showNumbers: lineNumbers ?? lineCount > 1,
    numberColumns: Math.max(
      1,
      ...(numbers ?? []).map((cells) => {
        return cells.length;
      }),
    ),
    hasSigns: (marks ?? []).some((entry) => {
      return entry.mark === "inserted" || entry.mark === "deleted";
    }),
    style,
  };
}

function useShownCode(code: string, reveal: StreamReveal) {
  const registry = useCodeBlockRegistry("CodeBlockContent");
  const { streaming } = use(CodeBlockStreamContext);
  const pace = useStreamPace(code, { streaming, reveal });
  const live = streaming || !pace.caughtUp;
  const visible = live ? pace.text : code;
  const shown = shownCodeOf(visible);
  const source = codeBlockSourceRef(registry, visible, String);
  return { live, shown, source };
}

function useStableValue<Value>(value: Value): Value {
  return useKeyedOnce(JSON.stringify(value) ?? "", () => {
    return value;
  });
}

function drawnNodes(nodes: ReturnType<typeof highlightNodes>, count: number) {
  let lines = 0;
  const kept: ReturnType<typeof highlightNodes> = [];
  for (const node of nodes) {
    if (node.type === "element") {
      lines += 1;
      if (lines > count) {
        break;
      }
    }
    kept.push(node);
  }
  return kept;
}

function useFold({
  expanded: expandedProp,
  defaultExpanded,
  onExpandedChange,
  streaming,
  foldable,
}: {
  expanded: boolean | undefined;
  defaultExpanded: boolean;
  onExpandedChange: ((expanded: boolean) => void) | undefined;
  streaming: boolean;
  foldable: boolean;
}) {
  const [chosen, setChosen] = useControllableState(expandedProp, defaultExpanded, onExpandedChange);
  const [streamOpened, setStreamOpened] = useState(false);
  if (streaming && !chosen && !streamOpened) {
    setStreamOpened(true);
  }
  const expanded = chosen || streamOpened;
  const changed = useKeyChanged(String(expanded));
  const opened = changed || expanded;
  return {
    foldable,
    expanded,
    opened,
    onExpandedChange: (next: boolean) => {
      setStreamOpened(false);
      setChosen(next);
    },
  };
}
