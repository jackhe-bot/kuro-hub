import { disclosurePanel } from "@/components/gelatin/styles/disclosure-panel";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { AccordionPanel } from "@ui-sdk/react/accordion";
import { type ComponentProps, use } from "react";

import { AccordionVariantContext, accordionVariants } from "./accordion-variants";

type AccordionContentProps = ComponentProps<typeof AccordionPanel>;

export function AccordionContent({ className, children, ...props }: AccordionContentProps) {
  const variant = use(AccordionVariantContext);
  const slots = accordionVariants({ variant });
  return (
    <AccordionPanel className={disclosurePanel({ kind: "accordion" })} {...props}>
      {(state) => {
        return (
          <div
            className={slots.content({
              className: [slots.inner(), resolveClassName(className, state)],
            })}
          >
            {typeof children === "function" ? children(state) : children}
          </div>
        );
      }}
    </AccordionPanel>
  );
}
