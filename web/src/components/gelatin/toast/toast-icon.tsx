import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import {
  CheckCircleIcon,
  CircleNotchIcon,
  InfoIcon,
  WarningIcon,
  XCircleIcon,
} from "@phosphor-icons/react/ssr";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

const ICONS = {
  success: { Icon: CheckCircleIcon, className: "text-success" },
  info: { Icon: InfoIcon, className: "text-info" },
  warning: { Icon: WarningIcon, className: "text-warning" },
  error: { Icon: XCircleIcon, className: "text-destructive" },
} as const;

function iconOf(type: string | undefined) {
  for (const [name, entry] of Object.entries(ICONS)) {
    if (name === type) {
      return entry;
    }
  }
  return undefined;
}

type ToastIconProps = Omit<PartProps<"span">, "children"> & {
  type: string | undefined;
};

export function ToastIcon({ type, className: classNameProp, render, ...props }: ToastIconProps) {
  const entry = iconOf(type);
  if (entry === undefined && type !== "loading") {
    return null;
  }
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "span",
    {
      "data-slot": "toast-icon",
      className: cn("flex shrink-0", className),
      ...props,
      children:
        entry === undefined ? (
          <CircleNotchIcon aria-hidden className="size-5 animate-spin text-muted-foreground" />
        ) : (
          <entry.Icon weight="fill" aria-hidden className={cn("size-5", entry.className)} />
        ),
    },
    render,
  );
}
