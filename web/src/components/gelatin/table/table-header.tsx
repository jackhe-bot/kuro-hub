import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

const tableHeader = tv({
  variants: {
    variant: {
      band: "[&>tr>*]:border-b-0 [&>tr>*]:pb-1 [&>tr>*]:before:absolute [&>tr>*]:before:inset-x-0 [&>tr>*]:before:top-0 [&>tr>*]:before:bottom-1 [&>tr>*]:before:-z-10 [&>tr>*]:before:bg-muted/60 group-data-[appearance=native]/table:[&>tr>*]:before:hidden [&>tr>*:first-child]:before:rounded-s-lg [&>tr>*:last-child]:before:rounded-e-lg",
      line: "[&>tr>*]:border-b [&>tr>*]:border-border/60",
    },
    sticky: {
      true: "[&>tr>*]:sticky [&>tr>*]:top-0 [&>tr>*]:z-10 [&>tr>*]:bg-background",
      false: "",
    },
  },
  base: "[&>tr>*]:relative [&>tr>*]:h-10",
  defaultVariants: { variant: "band" },
});

type TableHeaderProps = PartProps<"thead"> & {
  sticky?: boolean;
  variant?: "band" | "line";
};

export function TableHeader({
  sticky = false,
  variant,
  className: classNameProp,
  render,
  ...props
}: TableHeaderProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "thead",
    {
      "data-slot": "table-header",
      "data-sticky": sticky ? "" : undefined,
      "data-variant": variant ?? "band",
      className: tableHeader({ sticky, variant, className }),
      ...props,
    },
    render,
  );
}
