import { Input } from "@/components/gelatin/input/input";
import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import type { ComponentProps } from "react";

type SidebarInputProps = ComponentProps<typeof Input>;

export function SidebarInput({ className, ...props }: SidebarInputProps) {
  return (
    <Input
      autoComplete="off"
      data-part="sidebar-input"
      size="sm"
      className={(state) => {
        return cn(
          "sidebar-fold-open w-full bg-background shadow-none",
          resolveClassName(className, state),
        );
      }}
      {...props}
    />
  );
}
