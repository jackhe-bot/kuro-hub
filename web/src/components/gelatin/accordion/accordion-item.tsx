import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { AccordionItem as AccordionItemPrimitive } from "@ui-sdk/react/accordion";
import { type ComponentProps, use } from "react";

import { AccordionVariantContext, accordionVariants } from "./accordion-variants";

type AccordionItemProps = ComponentProps<typeof AccordionItemPrimitive>;

export function AccordionItem({ className, ...props }: AccordionItemProps) {
  const appearance = useAppearance(undefined);
  const variant = use(AccordionVariantContext);
  return (
    <AccordionItemPrimitive
      className={(state) => {
        return accordionVariants({ variant, appearance }).item({
          className: resolveClassName(className, state),
        });
      }}
      {...props}
    />
  );
}
