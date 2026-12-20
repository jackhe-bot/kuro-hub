import { notCredential } from "@/components/gelatin/styles/autofill";
import { popupSearch } from "@/components/gelatin/styles/popup-search";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/ssr";
import { inputHints } from "@ui-sdk/core";
import { SelectInput as SelectInputPrimitive } from "@ui-sdk/react/select";
import type { ComponentProps } from "react";

type SelectInputProps = ComponentProps<typeof SelectInputPrimitive>;

export function SelectInput({ className, ...props }: SelectInputProps) {
  const slots = popupSearch();
  return (
    <div data-slot="select-input-wrapper" className={slots.wrapper()}>
      <MagnifyingGlassIcon aria-hidden className={slots.icon()} />
      <SelectInputPrimitive
        {...inputHints("search")}
        {...notCredential}
        className={(state) => {
          return slots.input({ className: resolveClassName(className, state) });
        }}
        {...props}
      />
    </div>
  );
}
