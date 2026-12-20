import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { PaginationList } from "@ui-sdk/react/pagination";
import type { ComponentProps } from "react";

type PaginationContentProps = ComponentProps<typeof PaginationList>;

export function PaginationContent({ className, ...props }: PaginationContentProps) {
  return (
    <PaginationList
      className={(state) => {
        return cn(
          "flex min-w-0 flex-row flex-wrap items-center justify-center gap-1 hit-area-row",
          resolveClassName(className, state),
        );
      }}
      {...props}
    />
  );
}
