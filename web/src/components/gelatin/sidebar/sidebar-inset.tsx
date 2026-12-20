import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

type SidebarInsetProps = PartProps<"main">;

export function SidebarInset({ className: classNameProp, render, ...props }: SidebarInsetProps) {
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "main",
    {
      "data-slot": "sidebar-inset",
      className: cn(
        "relative flex w-full min-w-0 flex-1 flex-col bg-background",
        "md:[:is([data-variant=inset]~&,&:has(~[data-variant=inset]))]:m-2 md:[:is([data-variant=inset]~&,&:has(~[data-variant=inset]))]:overflow-clip md:[:is([data-variant=inset]~&,&:has(~[data-variant=inset]))]:rounded-xl md:[:is([data-variant=inset]~&,&:has(~[data-variant=inset]))]:shadow-sm",
        "md:[:is([data-variant=inset]~&,&:has(~[data-variant=inset]))]:transition-[margin] md:[:is([data-variant=inset]~&,&:has(~[data-variant=inset]))]:duration-(--duration-panel) md:[:is([data-variant=inset]~&,&:has(~[data-variant=inset]))]:ease-(--ease-panel)",
        "md:peer-data-[side=end]/sidebar:peer-data-[state=expanded]/sidebar:peer-data-[variant=inset]/sidebar:me-0 md:peer-data-[side=start]/sidebar:peer-data-[state=expanded]/sidebar:peer-data-[variant=inset]/sidebar:ms-0",
        "md:has-[~[data-side=end][data-state=expanded][data-variant=inset]]:me-0 md:has-[~[data-side=start][data-state=expanded][data-variant=inset]]:ms-0",
        className,
      ),
      ...props,
    },
    render,
  );
}
