import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { FieldGroup as FieldGroupPrimitive } from "@ui-sdk/react/field";
import type { ComponentProps } from "react";

type FieldGroupProps = ComponentProps<typeof FieldGroupPrimitive>;

export function FieldGroup({ className, ...props }: FieldGroupProps) {
  return (
    <FieldGroupPrimitive
      className={(state) => {
        return cn(
          "group/field-group @container/field-group flex w-full flex-col gap-7 data-[slot=checkbox-group]:gap-3 [&>[data-slot=field-group]]:gap-4",
          resolveClassName(className, state),
        );
      }}
      {...props}
    />
  );
}
