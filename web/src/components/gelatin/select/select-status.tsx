import { useListStatus } from "@/components/gelatin/controls/use-list-status";
import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { SelectStatus as SelectStatusPrimitive } from "@ui-sdk/react/select";
import type { ComponentProps } from "react";

type SelectStatusProps = ComponentProps<typeof SelectStatusPrimitive>;

export function SelectStatus({ className, children, ...props }: SelectStatusProps) {
  const statusText = useListStatus();
  return (
    <SelectStatusPrimitive
      className={(state) => {
        return cn("sr-only", resolveClassName(className, state));
      }}
      {...props}
    >
      {children ??
        ((state) => {
          return statusText(state);
        })}
    </SelectStatusPrimitive>
  );
}
