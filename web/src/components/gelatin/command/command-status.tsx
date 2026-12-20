import { useListStatus } from "@/components/gelatin/controls/use-list-status";
import { CommandStatus as CommandStatusPrimitive } from "@ui-sdk/react/command";
import type { ComponentProps } from "react";

type CommandStatusProps = ComponentProps<typeof CommandStatusPrimitive>;

export function CommandStatus({ children, ...props }: CommandStatusProps) {
  const statusText = useListStatus();
  return (
    <CommandStatusPrimitive className="sr-only" {...props}>
      {children ??
        ((state) => {
          return statusText(state);
        })}
    </CommandStatusPrimitive>
  );
}
