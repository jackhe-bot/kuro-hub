"use client";

import { Button } from "@/components/gelatin/button/button";
import { useMessages } from "@/components/gelatin/controls/messages";
import { notCredential } from "@/components/gelatin/styles/autofill";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { MagnifyingGlassIcon, XIcon } from "@phosphor-icons/react/ssr";
import { isComposing } from "@ui-sdk/core";
import { Input } from "@ui-sdk/react/input";
import { mergeProps } from "@ui-sdk/react/primitive";
import { type ComponentProps, type KeyboardEvent, use } from "react";

import { DropdownMenuFilterContext } from "./dropdown-menu-filter-context";
import { dropdownMenuMessages } from "./dropdown-menu-messages";

const dropdownMenuInput = tv({
  slots: {
    root: "-mx-1 -mt-1 mb-1 flex h-9 shrink-0 items-center gap-2 border-b border-border ps-3 pe-1",
    icon: "size-4 shrink-0 text-muted-foreground",
    input:
      "h-full min-w-0 flex-1 bg-transparent text-sm outline-hidden placeholder:text-muted-foreground",
    clear: "data-hidden:invisible",
  },
});

type DropdownMenuInputProps = Omit<
  ComponentProps<typeof Input>,
  "value" | "defaultValue" | "onValueChange"
>;

const FIELD_KEYS = new Set(["Home", "End", " ", "Tab"]);

function firstRow(field: HTMLElement) {
  return field
    .closest("[data-slot=menu-content]")
    ?.querySelector<HTMLElement>("[role^=menuitem]:not([aria-disabled=true])");
}

function focusOnOpen(field: HTMLInputElement | null) {
  if (field === null) {
    return undefined;
  }
  const frame = requestAnimationFrame(() => {
    field.focus({ preventScroll: true });
  });
  return () => {
    cancelAnimationFrame(frame);
  };
}

export function DropdownMenuInput({
  className,
  onKeyDown,
  placeholder,
  ...props
}: DropdownMenuInputProps) {
  const filter = use(DropdownMenuFilterContext);
  if (filter === null) {
    throw new Error("DropdownMenuInput must be inside a DropdownMenuFilter.");
  }
  const { query, setQuery } = filter;
  const messages = useMessages("dropdownMenu", dropdownMenuMessages);
  const slots = dropdownMenuInput();
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented) {
      return;
    }
    if (isComposing(event)) {
      event.stopPropagation();
      return;
    }
    if (event.key === "Escape") {
      if (query !== "") {
        event.preventDefault();
        event.stopPropagation();
        setQuery("");
      }
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      firstRow(event.currentTarget)?.click();
      return;
    }
    if (event.key.length === 1 || FIELD_KEYS.has(event.key) || event.key === "Backspace") {
      event.stopPropagation();
    }
  };
  return (
    <div data-slot="dropdown-menu-input" className={slots.root()}>
      <MagnifyingGlassIcon aria-hidden className={slots.icon()} />
      <Input
        aria-label={placeholder ?? messages.filter}
        placeholder={placeholder ?? messages.filter}
        {...notCredential}
        spellCheck={false}
        value={query}
        onValueChange={(next) => {
          setQuery(next);
        }}
        onKeyDown={handleKeyDown}
        className={(state) => {
          return slots.input({
            className: resolveClassName(className, state),
          });
        }}
        {...mergeProps({ ref: focusOnOpen }, props)}
      />
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={messages.clearFilter}
        tabIndex={-1}
        data-hidden={query === "" ? "" : undefined}
        className={slots.clear()}
        onClick={(event) => {
          setQuery("");
          event.currentTarget.parentElement?.querySelector("input")?.focus();
        }}
      >
        <XIcon aria-hidden />
      </Button>
    </div>
  );
}
