"use client";

import { ActionSwap } from "@/components/gelatin/action-swap/action-swap";
import { ActionSwapIcon } from "@/components/gelatin/action-swap/action-swap-icon";
import { ActionSwapLabel } from "@/components/gelatin/action-swap/action-swap-label";
import { useMessages } from "@/components/gelatin/controls/messages";
import { writeToClipboard } from "@/components/gelatin/styles/write-to-clipboard";
import { CheckIcon, CopyIcon, XIcon } from "@phosphor-icons/react/ssr";
import { announce } from "@ui-sdk/core";
import type { ComponentProps, ReactNode } from "react";

import { copyButtonMessages } from "./copy-button-messages";

type CopyButtonProps = Omit<
  ComponentProps<typeof ActionSwap>,
  | "value"
  | "onCopy"
  | "children"
  | "action"
  | "pressed"
  | "defaultPressed"
  | "onPressedChange"
  | "holdFor"
  | "afterHold"
  | "onError"
> & {
  children?: ReactNode;
  value?: string;
  getValue?: () => string | Promise<string>;
  timeout?: number;
  onCopy?: (value: string) => void;
  onCopyError?: (cause: unknown) => void;
};

export function CopyButton({
  value,
  getValue,
  timeout = 2000,
  onCopy,
  onCopyError,
  variant = "ghost",
  size,
  disabled,
  children,
  "aria-label": ariaLabel,
  ...props
}: CopyButtonProps) {
  const messages = useMessages("copyButton", copyButtonMessages);
  const hasText = children !== undefined && children !== null && children !== false;
  const copy = async () => {
    const source = getValue === undefined ? (value ?? "") : getValue();
    const text = await writeToClipboard(source);
    announce(messages.copied);
    onCopy?.(text);
  };
  return (
    <ActionSwap
      key={value}
      data-part="copy-button"
      variant={variant}
      size={size ?? (hasText ? "sm" : "icon-sm")}
      doneTone="plain"
      pressWhileDone="ignore"
      holdFor={timeout}
      failFor={timeout}
      disabled={
        disabled === true || (getValue === undefined && (value === undefined || value === ""))
      }
      aria-label={ariaLabel ?? (hasText ? undefined : messages.copy)}
      action={copy}
      onError={(cause) => {
        announce(messages.failed);
        onCopyError?.(cause);
      }}
      {...props}
    >
      <ActionSwapIcon>
        {(view) => {
          if (view === "done") {
            return <CheckIcon />;
          }
          if (view === "error") {
            return <XIcon />;
          }
          return view === "pending" && getValue !== undefined ? null : <CopyIcon />;
        }}
      </ActionSwapIcon>
      {typeof children === "string" ? (
        <ActionSwapLabel announce={() => ""}>
          {(view) => {
            if (view === "done") {
              return messages.copied;
            }
            return view === "error" ? messages.failed : children;
          }}
        </ActionSwapLabel>
      ) : (
        children
      )}
    </ActionSwap>
  );
}
