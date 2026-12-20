import { ControlsProvider } from "@/components/gelatin/controls/controls-provider";
import { useListAnnouncement } from "@/components/gelatin/controls/use-list-announcement";
import type { ControlSize } from "@/components/gelatin/styles/control-size";
import {
  Select as SelectPrimitive,
  type SelectProps as SelectPrimitiveProps,
} from "@ui-sdk/react/select";

type SelectProps<T = string, Multiple extends boolean | undefined = false> = SelectPrimitiveProps<
  T,
  Multiple
> & {
  size?: ControlSize;
};

export function Select<T = string, Multiple extends boolean | undefined = false>(
  props: SelectProps<T, Multiple>,
) {
  const announce = useListAnnouncement();
  return (
    <ControlsProvider size={props.size}>
      <SelectPrimitive<T, Multiple>
        {...props}
        presentation={props.presentation ?? "auto"}
        onOpenChange={(open, details) => {
          if (open && props.readOnly === true) {
            details.cancel();
            return;
          }
          props.onOpenChange?.(open, details);
        }}
        announcement={props.announcement ?? announce}
      />
    </ControlsProvider>
  );
}
