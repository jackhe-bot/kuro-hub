import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";
import { Separator } from "@ui-sdk/react/separator";
import type { ReactNode } from "react";

const fieldSeparator = tv({
  slots: {
    root: "relative -my-2 h-5 text-sm",
    line: "absolute inset-x-0 top-1/2 h-px bg-border",
    content: "relative mx-auto block w-fit bg-background px-2 text-muted-foreground",
  },
});

type FieldSeparatorProps = PartProps<"div"> & { children?: ReactNode };

export function FieldSeparator({
  className: classNameProp,
  children,
  render,
  ...props
}: FieldSeparatorProps) {
  const className = resolveClassName(classNameProp, {});
  const styles = fieldSeparator();
  return renderElement(
    "div",
    {
      "data-slot": "field-separator",
      "data-content": children === undefined ? undefined : "",
      className: styles.root({ className }),
      ...props,
      children: (
        <>
          <Separator decorative={children !== undefined} className={styles.line()} />
          {children === undefined ? null : (
            <span data-slot="field-separator-content" className={styles.content()}>
              {children}
            </span>
          )}
        </>
      ),
    },
    render,
  );
}
