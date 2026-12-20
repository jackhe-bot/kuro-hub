import { tv } from "./tv";

export const disclosurePanel = tv({
  base: [
    "overflow-hidden transition-[height] data-ending-style:h-0 data-starting-style:h-0",
    "duration-(--duration-panel) ease-(--ease-panel)",
  ],
  variants: {
    kind: {
      accordion: "h-(--accordion-panel-height)",
      collapsible: "h-(--collapsible-panel-height)",
      tree: "h-(--tree-group-height)",
    },
  },
});
