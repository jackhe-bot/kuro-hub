import { focusOutline } from "@/components/gelatin/styles/focus-ring";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { CaretDownIcon } from "@phosphor-icons/react/ssr";
import {
  AccordionHeader,
  AccordionTrigger as AccordionTriggerPrimitive,
} from "@ui-sdk/react/accordion";
import { type ComponentProps, use } from "react";

import { AccordionVariantContext, accordionVariants } from "./accordion-variants";

type AccordionTriggerProps = ComponentProps<typeof AccordionTriggerPrimitive> & {
  headerProps?: ComponentProps<typeof AccordionHeader>;
};

export function AccordionTrigger({
  className,
  children,
  headerProps,
  ...props
}: AccordionTriggerProps) {
  const variant = use(AccordionVariantContext);
  const slots = accordionVariants({ variant });
  return (
    <AccordionHeader
      {...headerProps}
      className={(state) => {
        return slots.header({ className: resolveClassName(headerProps?.className, state) });
      }}
    >
      <AccordionTriggerPrimitive
        className={(state) => {
          return focusOutline({
            className: slots.trigger({ className: resolveClassName(className, state) }),
          });
        }}
        {...props}
      >
        {(state) => {
          return (
            <>
              {typeof children === "function" ? children(state) : children}
              <CaretDownIcon aria-hidden />
            </>
          );
        }}
      </AccordionTriggerPrimitive>
    </AccordionHeader>
  );
}
