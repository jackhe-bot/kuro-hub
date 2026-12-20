import { tv } from "@/components/gelatin/styles/tv";

export const tabsOwnMarker = tv({
  base: [
    "group-[[data-variant=default]:is([data-reordering],:has(>[data-slot=tabs-indicator]:not([data-visible])))]/tabs-list:data-selected:bg-background",
    "group-[[data-variant=default]:is([data-reordering],:has(>[data-slot=tabs-indicator]:not([data-visible])))]/tabs-list:data-selected:shadow-sm",
    "dark:group-[[data-variant=default]:is([data-reordering],:has(>[data-slot=tabs-indicator]:not([data-visible])))]/tabs-list:data-selected:border-input",
    "dark:group-[[data-variant=default]:is([data-reordering],:has(>[data-slot=tabs-indicator]:not([data-visible])))]/tabs-list:data-selected:bg-input/30",
    "group-[[data-variant=line]:is([data-reordering],:has(>[data-slot=tabs-indicator]:not([data-visible])))]/tabs-list:data-selected:before:absolute",
    "group-[[data-variant=line]:is([data-reordering],:has(>[data-slot=tabs-indicator]:not([data-visible])))]/tabs-list:data-selected:before:rounded-full",
    "group-[[data-variant=line]:is([data-reordering],:has(>[data-slot=tabs-indicator]:not([data-visible])))]/tabs-list:data-selected:before:bg-foreground",
    "group-data-[orientation=horizontal]/tabs:group-[[data-variant=line]:is([data-reordering],:has(>[data-slot=tabs-indicator]:not([data-visible])))]/tabs-list:data-selected:before:inset-x-0",
    "group-data-[orientation=horizontal]/tabs:group-[[data-variant=line]:is([data-reordering],:has(>[data-slot=tabs-indicator]:not([data-visible])))]/tabs-list:data-selected:before:top-[calc(100%+1px)]",
    "group-data-[orientation=horizontal]/tabs:group-[[data-variant=line]:is([data-reordering],:has(>[data-slot=tabs-indicator]:not([data-visible])))]/tabs-list:data-selected:before:h-0.5",
    "group-data-[orientation=vertical]/tabs:group-[[data-variant=line]:is([data-reordering],:has(>[data-slot=tabs-indicator]:not([data-visible])))]/tabs-list:data-selected:before:inset-y-0",
    "group-data-[orientation=vertical]/tabs:group-[[data-variant=line]:is([data-reordering],:has(>[data-slot=tabs-indicator]:not([data-visible])))]/tabs-list:data-selected:before:start-[calc(100%+1px)]",
    "group-data-[orientation=vertical]/tabs:group-[[data-variant=line]:is([data-reordering],:has(>[data-slot=tabs-indicator]:not([data-visible])))]/tabs-list:data-selected:before:w-0.5",
  ],
});
