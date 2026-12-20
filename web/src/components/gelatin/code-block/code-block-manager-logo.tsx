import { cn } from "@/components/gelatin/styles/cn";
import type { ComponentProps } from "react";

import type { PackageManager } from "./package-manager-command";
import { PACKAGE_MANAGER_LOGOS } from "./package-manager-logos";

type CodeBlockManagerLogoProps = Omit<ComponentProps<"svg">, "children" | "viewBox"> & {
  manager: PackageManager;
  tone?: "color" | "mono";
};

export function CodeBlockManagerLogo({
  manager,
  tone = "color",
  className,
  ...props
}: CodeBlockManagerLogoProps) {
  const logo = PACKAGE_MANAGER_LOGOS[manager];
  const mono = tone === "mono";
  return (
    <svg
      aria-hidden
      data-slot="code-block-manager-logo"
      data-manager={manager}
      viewBox={mono ? logo.monoViewBox : logo.viewBox}
      fill="currentColor"
      className={cn("size-3.5 shrink-0", className)}
      {...props}
    >
      {(mono ? logo.mono : logo.paths).map((path) => {
        return (
          <path
            key={path.d}
            d={path.d}
            style={path.fill === undefined ? undefined : { fill: path.fill }}
            fillRule={path.evenOdd === true ? "evenodd" : undefined}
          />
        );
      })}
    </svg>
  );
}
