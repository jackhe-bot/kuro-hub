import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { Separator as SeparatorPrimitive } from "@ui-sdk/react/separator";
import type { ComponentProps, ReactNode } from "react";

import {
  separatorLabel,
  type SeparatorVariantProps,
  separatorVariants,
} from "./separator-variants";

const SETS_HEIGHT = /(?:^|\s)(?:[^\s:]+:)*(?:h|size)-(?!auto(?:\s|$))/u;

type SeparatorProps = Omit<ComponentProps<typeof SeparatorPrimitive>, "children"> &
  Pick<SeparatorVariantProps, "variant" | "tone"> & {
    children?: ReactNode;
  };

export function Separator({
  orientation = "horizontal",
  decorative = true,
  variant = "solid",
  tone = "default",
  className,
  children,
  ...props
}: SeparatorProps) {
  const line = separatorVariants({ orientation, variant, tone });
  if (children !== undefined && orientation === "horizontal") {
    const label = separatorLabel();
    return (
      <SeparatorPrimitive
        orientation={orientation}
        decorative={decorative}
        data-variant={variant}
        aria-label={typeof children === "string" && !decorative ? children : undefined}
        className={(state) => {
          return label.root({ className: resolveClassName(className, state) });
        }}
        {...props}
      >
        <span aria-hidden className={label.half({ className: line })} />
        <span data-slot="separator-label" className={label.label()}>
          {children}
        </span>
        <span aria-hidden className={label.half({ className: line })} />
      </SeparatorPrimitive>
    );
  }
  return (
    <SeparatorPrimitive
      orientation={orientation}
      decorative={decorative}
      data-variant={variant}
      className={(state) => {
        const resolved = resolveClassName(className, state);
        const centered =
          orientation === "vertical" && SETS_HEIGHT.test(resolved ?? "")
            ? "self-center"
            : undefined;
        return separatorVariants({
          orientation,
          variant,
          tone,
          className: [centered, resolved],
        });
      }}
      {...props}
    />
  );
}
