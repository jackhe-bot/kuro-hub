import type { ComponentProps } from "react";

import { Field } from "./field";

type FieldItemProps = Omit<ComponentProps<typeof Field>, "orientation">;

export function FieldItem(props: FieldItemProps) {
  return <Field data-part="field-item" orientation="horizontal" {...props} />;
}
