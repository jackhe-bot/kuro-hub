import { popupSurface } from "@/components/gelatin/styles/popup-surface";
import { tv } from "@/components/gelatin/styles/tv";

export const popoverContentVariants = tv({
  extend: popupSurface,
  variants: {
    padding: {
      default: "",
      tight: "",
      none: "",
    },
    closeButton: {
      true: "pe-10",
      false: "",
    },
  },
  compoundVariants: [
    {
      content: "panel",
      padding: "tight",
      className: "w-auto p-1 data-[presentation=sheet]:p-1 data-[presentation=sheet]:pt-7",
    },
    {
      content: "panel",
      padding: "none",
      className: "w-auto p-0 data-[presentation=sheet]:p-0 data-[presentation=sheet]:pt-7",
    },
  ],
  defaultVariants: { content: "panel", padding: "default", closeButton: false },
});
