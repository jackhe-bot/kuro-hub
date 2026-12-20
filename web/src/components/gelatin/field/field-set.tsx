import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { FieldSet as FieldSetPrimitive } from "@ui-sdk/react/field";
import type { ComponentProps } from "react";

type FieldSetProps = ComponentProps<typeof FieldSetPrimitive>;

export function FieldSet({ className, ...props }: FieldSetProps) {
  return (
    <FieldSetPrimitive
      className={(state) => {
        return cn(
          "flex flex-col gap-6",
          "has-[>[data-slot=checkbox-group]]:gap-3 has-[>[data-slot=radio-group]]:gap-3",
          resolveClassName(className, state),
        );
      }}
      {...props}
    />
  );
}
