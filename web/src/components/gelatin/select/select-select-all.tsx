import { commonMessages, useMessages } from "@/components/gelatin/controls/messages";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useControlSize } from "@/components/gelatin/controls/use-control-size";
import { listItem } from "@/components/gelatin/styles/list-item";
import { listItemText } from "@/components/gelatin/styles/list-item-text";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { CheckIcon, MinusIcon } from "@phosphor-icons/react/ssr";
import { SelectSelectAll as SelectSelectAllPrimitive } from "@ui-sdk/react/select";
import type { ComponentProps } from "react";

type SelectSelectAllProps = ComponentProps<typeof SelectSelectAllPrimitive>;

export function SelectSelectAll({ className, children, ...props }: SelectSelectAllProps) {
  const messages = useMessages("common", commonMessages);
  const appearance = useAppearance(undefined);
  const size = useControlSize(undefined);
  return (
    <SelectSelectAllPrimitive
      className={(state) => {
        return listItem({ appearance, size, className: resolveClassName(className, state) });
      }}
      {...props}
    >
      {(state) => {
        return (
          <>
            <span className={listItemText()}>
              {typeof children === "function" ? children(state) : (children ?? messages.selectAll)}
            </span>
            <span
              aria-hidden
              className="absolute end-2 flex size-3.5 items-center justify-center text-foreground"
            >
              {state.checked ? (
                <CheckIcon weight="bold" className="size-3.5 text-foreground" />
              ) : null}
              {state.indeterminate ? (
                <MinusIcon weight="bold" className="size-3.5 text-foreground" />
              ) : null}
            </span>
          </>
        );
      }}
    </SelectSelectAllPrimitive>
  );
}
