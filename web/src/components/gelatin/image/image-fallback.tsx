import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type ImageFallbackProps = PartProps<"span">;

export function ImageFallback({ className: classNameProp, render, ...props }: ImageFallbackProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "span",
    {
      "data-slot": "image-fallback",
      className: cn(
        "absolute inset-0 flex flex-col items-center justify-center gap-1 p-4 text-center text-sm/5 text-muted-foreground [&_svg:not([class*='size-'])]:size-5",
        className,
      ),
      ...props,
    },
    render,
  );
}
