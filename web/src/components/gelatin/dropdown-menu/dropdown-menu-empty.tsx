"use client";

import { useMessages } from "@/components/gelatin/controls/messages";
import { usePushOnChange } from "@/components/gelatin/hooks/use-push-on-change";
import { cn } from "@/components/gelatin/styles/cn";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { announce, prepareAnnouncements } from "@ui-sdk/core";
import { mergeProps, type PartProps, renderElement } from "@ui-sdk/react/primitive";
import { useRef, useState } from "react";

import { useMenuFilterQuery } from "./dropdown-menu-filter-context";
import { dropdownMenuMessages } from "./dropdown-menu-messages";

type DropdownMenuEmptyProps = PartProps<"div">;

export function DropdownMenuEmpty({
  className: classNameProp,
  render,
  children,
  ...props
}: DropdownMenuEmptyProps) {
  const query = useMenuFilterQuery();
  const messages = useMessages("dropdownMenu", dropdownMenuMessages);
  const className = resolveClassName(classNameProp, {});
  const [line, setLine] = useState<HTMLDivElement | null>(null);
  const wasEmptyRef = useRef(false);
  const bindLine = (el: HTMLDivElement | null) => {
    setLine(el);
    if (el !== null) {
      prepareAnnouncements(el.ownerDocument);
    }
  };
  usePushOnChange(
    [query, line],
    () => {
      const empty =
        line !== null &&
        query.trim() !== "" &&
        line.parentElement?.querySelector("[role^=menuitem]") === null;
      if (empty && !wasEmptyRef.current && line.textContent) {
        announce(line.textContent);
      }
      wasEmptyRef.current = empty;
    },
    { initial: "push" },
  );
  return renderElement(
    "div",
    mergeProps(
      {
        "data-slot": "dropdown-menu-empty",
        className: cn(
          "px-2 py-6 text-center text-sm text-muted-foreground group-has-[[role^=menuitem]]/menu-list:hidden",
          className,
        ),
        children: query.trim() === "" ? null : (children ?? messages.empty),
        ref: bindLine,
      },
      props,
    ),
    render,
  );
}
