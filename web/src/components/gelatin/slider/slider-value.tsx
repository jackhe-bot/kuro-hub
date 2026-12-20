import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { SliderValue as SliderValuePrimitive } from "@ui-sdk/react/slider";
import type { ComponentProps } from "react";

type SliderValueProps = ComponentProps<typeof SliderValuePrimitive>;

export function SliderValue({ className, ...props }: SliderValueProps) {
  return (
    <SliderValuePrimitive
      className={(state) => {
        return cn(
          "order-first mb-1 basis-full text-end text-sm text-muted-foreground tabular-nums data-[orientation=vertical]:order-last data-[orientation=vertical]:mt-3 data-[orientation=vertical]:mb-0 data-[orientation=vertical]:text-center",
          resolveClassName(className, state),
        );
      }}
      {...props}
    />
  );
}
