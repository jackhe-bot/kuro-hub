import { SelectValue as SelectValuePrimitive } from "@ui-sdk/react/select";
import type { ComponentProps } from "react";

type SelectValueProps = ComponentProps<typeof SelectValuePrimitive>;

export function SelectValue(props: SelectValueProps) {
  return <SelectValuePrimitive {...props} />;
}
