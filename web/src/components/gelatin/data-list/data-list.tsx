import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

import { dataListVariants } from "./data-list-variants";

type DataListProps = PartProps<"dl"> & {
  orientation?: "horizontal" | "vertical";
  divider?: boolean;
  leader?: boolean;
};

export function DataList({
  orientation = "horizontal",
  divider = false,
  leader = false,
  className,
  render,
  ...props
}: DataListProps) {
  return renderElement(
    "dl",
    {
      ...props,
      "data-slot": "data-list",
      "data-orientation": orientation,
      "data-divider": divider ? "" : undefined,
      "data-leader": leader ? "" : undefined,
      className: dataListVariants({
        orientation,
        divider,
        leader,
        className: resolveClassName(className, {}),
      }),
    },
    render,
  );
}
