import { modalPanel } from "@/components/gelatin/styles/modal-panel";
import { modalStack } from "@/components/gelatin/styles/modal-stack";
import { tv } from "@/components/gelatin/styles/tv";

export const dialogContentVariants = tv({
  extend: modalPanel,
  base: [
    modalStack(),
    "data-[presentation=sheet]:overflow-visible data-[presentation=sheet]:not-has-data-[slot=dialog-body]:max-h-none",
    "has-data-[slot=dialog-body]:flex has-data-[slot=dialog-body]:flex-col has-data-[slot=dialog-body]:overflow-clip",
  ],
  variants: {
    size: {
      sm: "not-data-[presentation=sheet]:sm:max-w-sm",
      default: "not-data-[presentation=sheet]:sm:max-w-lg",
      lg: "not-data-[presentation=sheet]:sm:max-w-2xl",
      xl: "not-data-[presentation=sheet]:sm:max-w-3xl",
    },
    closeButton: {
      true: "*:data-[slot=dialog-header]:px-8 sm:*:data-[slot=dialog-header]:ps-0",
      false: "",
    },
  },
  defaultVariants: { size: "default", closeButton: true },
});
