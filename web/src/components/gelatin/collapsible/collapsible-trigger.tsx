import { CollapsibleTrigger as CollapsibleTriggerPrimitive } from "@ui-sdk/react/collapsible";
import type { ComponentProps } from "react";

type CollapsibleTriggerProps = ComponentProps<typeof CollapsibleTriggerPrimitive>;

export function CollapsibleTrigger(props: CollapsibleTriggerProps) {
  return <CollapsibleTriggerPrimitive {...props} />;
}
