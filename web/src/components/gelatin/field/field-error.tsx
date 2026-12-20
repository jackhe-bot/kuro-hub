import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { FieldError as FieldErrorPrimitive } from "@ui-sdk/react/field";
import type { ComponentProps } from "react";

type FieldErrorProps = ComponentProps<typeof FieldErrorPrimitive> & {
  errors?: readonly (Readonly<{ message?: string }> | undefined)[];
};

export function FieldError({ className, errors, children, ...props }: FieldErrorProps) {
  const messages = [
    ...new Set(
      (errors ?? []).flatMap((error) => {
        return error?.message === undefined ? [] : [error.message];
      }),
    ),
  ];
  return (
    <FieldErrorPrimitive
      className={(state) => {
        return cn("text-sm font-normal text-destructive", resolveClassName(className, state));
      }}
      {...props}
    >
      {children ??
        (messages.length > 1 ? (
          <ul className="ms-4 flex list-disc flex-col gap-1">
            {messages.map((message) => {
              return <li key={message}>{message}</li>;
            })}
          </ul>
        ) : (
          messages[0]
        ))}
    </FieldErrorPrimitive>
  );
}
