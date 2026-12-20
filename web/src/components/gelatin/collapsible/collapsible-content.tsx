import { disclosurePanel } from "@/components/gelatin/styles/disclosure-panel";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { CollapsiblePanel } from "@ui-sdk/react/collapsible";
import type { ComponentProps } from "react";

type CollapsibleContentProps = ComponentProps<typeof CollapsiblePanel>;

const collapsibleContent = tv({
  extend: disclosurePanel,
  base: "transition-[height,opacity] data-ending-style:opacity-0 data-starting-style:opacity-0",
});

export function CollapsibleContent({ className, ...props }: CollapsibleContentProps) {
  return (
    <CollapsiblePanel
      className={(state) => {
        return collapsibleContent({
          kind: "collapsible",
          className: resolveClassName(className, state),
        });
      }}
      {...props}
    />
  );
}
