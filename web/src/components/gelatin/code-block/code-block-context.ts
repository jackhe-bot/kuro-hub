import type { PartRegistry } from "@/components/gelatin/hooks/part-registry";
import { createContext, use } from "react";

export type CodeBlockSource = { code: () => string; element: () => HTMLElement | null };

export function shownCodeIn(registry: PartRegistry<CodeBlockSource>): string {
  const sources = registry.read();
  const shown = sources.find((source) => {
    return source.element()?.checkVisibility() ?? false;
  });
  return (shown ?? sources.at(-1))?.code() ?? "";
}

export const CodeBlockRegistryContext = createContext<PartRegistry<CodeBlockSource> | null>(null);

export const CodeBlockWrapContext = createContext<{
  wrap: boolean;
  setWrap: (wrap: boolean) => void;
} | null>(null);

export type CodeBlockInterrupt = "stopped" | "cut-off";

export const CodeBlockStreamContext = createContext<{
  streaming: boolean;
  streamed: boolean;
  interrupted: CodeBlockInterrupt | undefined;
}>({ streaming: false, streamed: false, interrupted: undefined });

export const CodeBlockRowContext = createContext(false);

export function useCodeBlockRegistry(part: string): PartRegistry<CodeBlockSource> {
  const registry = use(CodeBlockRegistryContext);
  if (registry === null) {
    throw new Error(`${part} must be inside a CodeBlock.`);
  }
  return registry;
}

export function codeBlockSourceRef<Value>(
  registry: PartRegistry<CodeBlockSource> | null,
  value: Value,
  code: (value: Value) => string,
) {
  return (element: HTMLElement | null) => {
    if (element === null || registry === null) {
      return undefined;
    }
    return registry.register({
      code: () => {
        return code(value);
      },
      element: () => {
        return element;
      },
    });
  };
}

export function lineCountOf(code: string) {
  if (code === "") {
    return 0;
  }
  return shownCodeOf(code).split("\n").length;
}

export function shownCodeOf(code: string) {
  const normalized = code.replaceAll(/\r\n?/gu, "\n");
  return normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
}
