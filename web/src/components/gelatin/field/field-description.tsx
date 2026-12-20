import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { FieldDescription as FieldDescriptionPrimitive } from "@ui-sdk/react/field";
import type { ComponentProps } from "react";

type FieldDescriptionProps = ComponentProps<typeof FieldDescriptionPrimitive>;

export function FieldDescription({ className, ...props }: FieldDescriptionProps) {
  return (
    <FieldDescriptionPrimitive
      className={(state) => {
        return cn(
          "text-sm leading-normal font-normal text-muted-foreground group-data-[orientation=horizontal]/field:text-balance",
          "last:mt-0 nth-last-2:-mt-1 [[data-variant=legend]+&]:-mt-1.5",
          "group-has-data-[slot=field-error]/field:hidden",
          "[&>a]:underline [&>a]:underline-offset-4 [&>a:hover]:text-primary",
          resolveClassName(className, state),
        );
      }}
      {...props}
    />
  );
}
