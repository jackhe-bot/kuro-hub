import { buttonVariants } from "@/components/gelatin/button/button-variants";
import { commonMessages, useMessages } from "@/components/gelatin/controls/messages";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { XIcon } from "@phosphor-icons/react/ssr";
import { SelectClear as SelectClearPrimitive } from "@ui-sdk/react/select";
import type { ComponentProps } from "react";

type SelectClearProps = ComponentProps<typeof SelectClearPrimitive>;

export function SelectClear({ className, children, ...props }: SelectClearProps) {
  const messages = useMessages("common", commonMessages);
  const appearance = useAppearance(undefined);
  return (
    <SelectClearPrimitive
      aria-label={messages.clear}
      className={(state) => {
        return buttonVariants({
          variant: "ghost",
          size: "icon-sm",
          appearance,
          className: [
            appearance === "native"
              ? "rounded-full radius-picked:rounded-[calc(var(--radius)/3)]"
              : "rounded-[4px] radius-picked:rounded-[calc(var(--radius)/3)]",
            "text-muted-foreground",
            resolveClassName(className, state),
          ],
        });
      }}
      {...props}
    >
      {children ?? <XIcon aria-hidden />}
    </SelectClearPrimitive>
  );
}
