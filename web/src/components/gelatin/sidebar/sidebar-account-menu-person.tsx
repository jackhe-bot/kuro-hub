import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { type PartProps, renderElement } from "@ui-sdk/react/primitive";

import { SidebarPersonAvatar } from "./sidebar-person-avatar";

const sidebarAccountMenuPerson = tv({
  slots: {
    root: "flex min-w-0 items-center gap-2 px-2 py-1.5",
    text: "grid min-w-0 flex-1",
    name: "truncate text-sm leading-5 font-medium",
    email: "truncate text-start text-xs leading-4 text-muted-foreground rtl:text-end",
  },
});

type SidebarAccountMenuPersonProps = Omit<PartProps<"div">, "children"> &
  Readonly<{ name: string; email: string; imageUrl?: string }>;

export function SidebarAccountMenuPerson({
  name,
  email,
  imageUrl,
  className: classNameProp,
  render,
  ...props
}: SidebarAccountMenuPersonProps) {
  const slots = sidebarAccountMenuPerson();
  const className = resolveClassName(classNameProp, {});
  return renderElement(
    "div",
    {
      "data-slot": "sidebar-account-menu-person",
      className: slots.root({ className }),
      children: (
        <>
          <SidebarPersonAvatar name={name} imageUrl={imageUrl} />
          <span className={slots.text()}>
            <span className={slots.name()}>{name}</span>
            <span dir="ltr" className={slots.email()}>
              {email}
            </span>
          </span>
        </>
      ),
      ...props,
    },
    render,
  );
}
