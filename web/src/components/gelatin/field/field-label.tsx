import { label } from "@/components/gelatin/styles/label";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { FieldLabel as FieldLabelPrimitive } from "@ui-sdk/react/field";
import type { ComponentProps } from "react";

const fieldLabel = tv({
  extend: label,
  base: [
    "group/field-label peer/field-label w-fit leading-snug",
    "has-[>[data-slot=field]]:w-full has-[>[data-slot=field]]:flex-col has-[>[data-slot=field]]:rounded-md has-[>[data-slot=field]]:border has-[>[data-slot=field]]:border-border *:data-[slot=field]:p-4",
    "has-data-checked:border-primary has-data-checked:bg-primary/5 dark:has-data-checked:bg-primary/10",
  ],
});

type FieldLabelProps = ComponentProps<typeof FieldLabelPrimitive>;

export function FieldLabel({ className, ...props }: FieldLabelProps) {
  return (
    <FieldLabelPrimitive
      className={(state) => {
        return fieldLabel({ className: resolveClassName(className, state) });
      }}
      {...props}
    />
  );
}
