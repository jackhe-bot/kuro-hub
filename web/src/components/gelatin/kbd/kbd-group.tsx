import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { renderElement, type PartProps } from "@ui-sdk/react/primitive";

type KbdGroupProps = PartProps<"kbd">;

export function KbdGroup({ className, render, ...props }: KbdGroupProps) {
  return renderElement(
    "kbd",
    {
      dir: "ltr",
      ...props,
      "data-slot": "kbd-group",
      className: cn("inline-flex items-center gap-1", resolveClassName(className, {})),
    },
    render,
  );
}
