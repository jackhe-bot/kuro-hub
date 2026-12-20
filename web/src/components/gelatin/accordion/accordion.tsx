import { ControlsProvider } from "@/components/gelatin/controls/controls-provider";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { roleWhenNamed } from "@/components/gelatin/styles/named-role";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { Accordion as AccordionPrimitive } from "@ui-sdk/react/accordion";
import type { ComponentProps } from "react";

import {
  type AccordionVariant,
  AccordionVariantContext,
  accordionVariants,
} from "./accordion-variants";

type AccordionProps = Omit<ComponentProps<typeof AccordionPrimitive>, "multiple"> & {
  type?: "single" | "multiple";
  variant?: AccordionVariant;
  appearance?: Appearance;
};

export function Accordion({
  type = "single",
  variant = "default",
  appearance: appearanceProp,
  hiddenUntilFound = true,
  className,
  ...props
}: AccordionProps) {
  const appearance = useAppearance(appearanceProp);
  return (
    <ControlsProvider appearance={appearance}>
      <AccordionVariantContext value={variant}>
        <AccordionPrimitive
          multiple={type === "multiple"}
          hiddenUntilFound={hiddenUntilFound}
          data-variant={variant}
          data-appearance={appearance}
          role={roleWhenNamed(props)}
          className={(state) => {
            return accordionVariants({ variant, appearance }).root({
              className: resolveClassName(className, state),
            });
          }}
          {...props}
        />
      </AccordionVariantContext>
    </ControlsProvider>
  );
}
