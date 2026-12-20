"use client";

import { useMessages } from "@/components/gelatin/controls/messages";
import type { ComponentProps, ReactNode } from "react";

import { CodeBlockActions } from "./code-block-actions";
import { CodeBlockContent } from "./code-block-content";
import { CodeBlockCopyButton } from "./code-block-copy-button";
import { CodeBlockHeader } from "./code-block-header";
import { CodeBlockManagerLogo } from "./code-block-manager-logo";
import { codeBlockMessages } from "./code-block-messages";
import { CodeBlockTab } from "./code-block-tab";
import { CodeBlockTabsContent } from "./code-block-tabs-content";
import { CodeBlockTabsList } from "./code-block-tabs-list";
import { CodeBlockTabs } from "./code-block-tabs";
import { CodeBlock } from "./code-block";
import {
  PACKAGE_MANAGERS,
  type PackageManager,
  toPackageManagerCommand,
} from "./package-manager-command";

type CodeBlockInstallProps = Omit<ComponentProps<typeof CodeBlock>, "children"> & {
  command: string;
  managers?: ReadonlyArray<PackageManager>;
  syncKey?: string | null;
  prompt?: string;
  label?: string;
  marks?: Partial<Record<PackageManager, ReactNode>>;
  markTone?: "color" | "mono";
  copyLabel?: string;
  onCopyCommand?: (command: string) => void;
  copy?: "header" | "line";
  children?: ReactNode;
};

export function CodeBlockInstall({
  command,
  managers = PACKAGE_MANAGERS,
  syncKey = "package-manager",
  prompt = "$",
  label,
  marks,
  markTone = "color",
  copyLabel,
  onCopyCommand,
  copy = "header",
  children,
  ...props
}: CodeBlockInstallProps) {
  const messages = useMessages("codeBlock", codeBlockMessages);
  return (
    <CodeBlock {...props}>
      <CodeBlockTabs defaultValue={managers[0]} syncKey={syncKey ?? undefined}>
        <CodeBlockHeader>
          <CodeBlockTabsList aria-label={label ?? messages.packageManager}>
            {managers.map((manager) => {
              return (
                <CodeBlockTab key={manager} value={manager}>
                  {marks?.[manager] ?? <CodeBlockManagerLogo manager={manager} tone={markTone} />}
                  {manager}
                </CodeBlockTab>
              );
            })}
          </CodeBlockTabsList>
          {children === undefined && copy === "line" ? null : (
            <CodeBlockActions>
              {children}
              {copy === "header" ? (
                <CodeBlockCopyButton aria-label={copyLabel} onCopy={onCopyCommand} />
              ) : null}
            </CodeBlockActions>
          )}
        </CodeBlockHeader>
        {managers.map((manager) => {
          return (
            <CodeBlockTabsContent key={manager} value={manager} className="relative">
              <CodeBlockContent
                code={toPackageManagerCommand(command, manager)}
                lang="shell"
                prompt={prompt}
                lineNumbers={false}
              />
              {copy === "line" ? (
                <CodeBlockCopyButton aria-label={copyLabel} onCopy={onCopyCommand} />
              ) : null}
            </CodeBlockTabsContent>
          );
        })}
      </CodeBlockTabs>
    </CodeBlock>
  );
}
