import { ControlsProvider } from "@/components/gelatin/controls/controls-provider";
import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import { useListAnnouncement } from "@/components/gelatin/controls/use-list-announcement";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import type { ControlSize } from "@/components/gelatin/styles/control-size";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { Command as CommandPrimitive } from "@ui-sdk/react/command";
import type { ComponentProps } from "react";

const command = tv({
  base: "flex size-full flex-col overflow-hidden bg-popover text-popover-foreground",
  variants: { appearance: { default: "rounded-md", native: "rounded-xl" } },
  defaultVariants: { appearance: "default" },
});

type CommandProps = ComponentProps<typeof CommandPrimitive> & {
  size?: ControlSize;
  appearance?: Appearance;
};

export function Command({
  size = "sm",
  appearance: appearanceProp,
  className,
  announcement,
  ...props
}: CommandProps) {
  const appearance = useAppearance(appearanceProp);
  const announce = useListAnnouncement();
  return (
    <ControlsProvider size={size} appearance={appearance}>
      <CommandPrimitive
        data-appearance={appearance}
        announcement={announcement ?? announce}
        className={(state) => {
          return command({ appearance, className: resolveClassName(className, state) });
        }}
        {...props}
      />
    </ControlsProvider>
  );
}
