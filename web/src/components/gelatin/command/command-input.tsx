import { notCredential } from "@/components/gelatin/styles/autofill";
import { popupSearch } from "@/components/gelatin/styles/popup-search";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/ssr";
import { inputHints } from "@ui-sdk/core";
import { CommandInput as CommandInputPrimitive } from "@ui-sdk/react/command";
import type { ComponentProps, ReactNode } from "react";

type CommandInputProps = Omit<ComponentProps<typeof CommandInputPrimitive>, "children"> & {
  children?: ReactNode;
};

export function CommandInput({ className, children, ...props }: CommandInputProps) {
  const slots = popupSearch();
  return (
    <div data-slot="command-input-wrapper" className={slots.wrapper()}>
      <MagnifyingGlassIcon aria-hidden className={slots.icon()} />
      <CommandInputPrimitive
        {...inputHints("search")}
        {...notCredential}
        className={(state) => {
          return slots.input({ className: resolveClassName(className, state) });
        }}
        {...props}
      />
      {children}
    </div>
  );
}
