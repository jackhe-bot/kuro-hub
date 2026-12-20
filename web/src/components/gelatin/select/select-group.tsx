import { SelectGroup as SelectGroupPrimitive } from "@ui-sdk/react/select";
import type { ComponentProps } from "react";

type SelectGroupProps = ComponentProps<typeof SelectGroupPrimitive>;

export function SelectGroup(props: SelectGroupProps) {
  return <SelectGroupPrimitive {...props} />;
}
