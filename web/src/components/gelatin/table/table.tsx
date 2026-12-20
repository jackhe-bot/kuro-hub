import { useAppearance } from "@/components/gelatin/controls/use-appearance";
import type { Appearance } from "@/components/gelatin/styles/appearance";
import { cn } from "@/components/gelatin/styles/cn";
import { focusOutline } from "@/components/gelatin/styles/focus-ring";
import { createSizeObserver } from "@/components/gelatin/styles/observe-size";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";
import type { ComponentProps } from "react";

type TableProps = PartProps<"table"> & {
  appearance?: Appearance;
  containerProps?: Omit<ComponentProps<"div">, "tabIndex" | "role" | "ref" | "children">;
};

function bindScrollRegion(
  box: HTMLDivElement,
  label: string | undefined,
  labelledBy: string | undefined,
) {
  const set = (name: string, value: string | undefined) => {
    if (value === undefined) {
      box.removeAttribute(name);
    } else {
      box.setAttribute(name, value);
    }
  };
  const update = () => {
    const style = getComputedStyle(box);
    const scrolls =
      (style.overflowX !== "visible" && box.scrollWidth > box.clientWidth) ||
      (style.overflowY !== "visible" && box.scrollHeight > box.clientHeight);
    const caption = box.querySelector(":scope > table > caption")?.id;
    const named =
      label === undefined ? (labelledBy ?? (caption === "" ? undefined : caption)) : undefined;
    set("tabindex", scrolls ? "0" : undefined);
    set("role", scrolls && (label !== undefined || named !== undefined) ? "region" : undefined);
    set("aria-label", scrolls ? label : undefined);
    set("aria-labelledby", scrolls ? named : undefined);
  };
  update();
  const observer = createSizeObserver(update);
  observer.observe(box);
  if (box.firstElementChild !== null) {
    observer.observe(box.firstElementChild);
  }
  return () => {
    observer.disconnect();
  };
}

export function Table({
  appearance: appearanceProp,
  containerProps,
  className,
  render,
  ...props
}: TableProps) {
  const appearance = useAppearance(appearanceProp);
  const {
    "aria-label": label,
    "aria-labelledby": labelledBy,
    className: boxClassName,
    ...boxProps
  } = containerProps ?? {};
  return (
    <div
      {...boxProps}
      ref={(box) => {
        return box === null ? undefined : bindScrollRegion(box, label, labelledBy);
      }}
      data-slot="table-container"
      data-appearance={appearance}
      className={cn(
        "group/table relative w-full overflow-x-auto rounded-md",
        focusOutline(),
        boxClassName,
      )}
    >
      {renderElement(
        "table",
        {
          "data-slot": "table",
          className: cn(
            "isolate w-full caption-bottom border-separate border-spacing-0 text-sm",
            resolveClassName(className, {}),
          ),
          ...props,
        },
        render,
      )}
    </div>
  );
}
