import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { renderElement, type PartProps } from "@ui-sdk/react/primitive";

const emptyMedia = tv({
  base: "mb-2 flex max-w-full shrink-0 items-center justify-center [&_svg]:pointer-events-none [&_svg]:shrink-0",
  variants: {
    variant: {
      default: "bg-transparent",
      icon: [
        "size-10 rounded-lg bg-muted text-foreground [&_svg:not([class*='size-'])]:size-6",
        "group-data-[appearance=native]/empty:size-12 group-data-[appearance=native]/empty:rounded-xl group-data-[appearance=native]/empty:bg-background group-data-[appearance=native]/empty:shadow-sm group-data-[appearance=native]/empty:ring-1 group-data-[appearance=native]/empty:ring-foreground/6",
      ],
    },
  },
  defaultVariants: { variant: "default" },
});

type EmptyMediaProps = PartProps<"div"> & {
  variant?: "default" | "icon";
};

export function EmptyMedia({ variant = "default", className, render, ...props }: EmptyMediaProps) {
  return renderElement(
    "div",
    {
      ...props,
      "data-slot": "empty-icon",
      "data-variant": variant,
      className: emptyMedia({ variant, className: resolveClassName(className, {}) }),
    },
    render,
  );
}
