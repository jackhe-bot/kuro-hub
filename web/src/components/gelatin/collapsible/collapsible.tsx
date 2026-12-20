import { roleWhenNamed } from "@/components/gelatin/styles/named-role";
import { Collapsible as CollapsiblePrimitive } from "@ui-sdk/react/collapsible";
import type { ComponentProps } from "react";

type CollapsibleProps = ComponentProps<typeof CollapsiblePrimitive>;

export function Collapsible(props: CollapsibleProps) {
  return <CollapsiblePrimitive role={roleWhenNamed(props)} {...props} />;
}
