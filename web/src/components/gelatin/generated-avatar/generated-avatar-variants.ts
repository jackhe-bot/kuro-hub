import { tv } from "@/components/gelatin/styles/tv";

export const generatedAvatarImage = tv({
  slots: {
    face: "absolute inset-0 z-1 overflow-hidden rounded-[inherit]",
    picture: "size-full rounded-[inherit] object-cover group-data-inset/avatar:p-0.5",
  },
  variants: {
    ground: {
      none: {},
      "0": { picture: "bg-[#ffe1d0] bg-clip-content dark:bg-[#502510]" },
      "1": { picture: "bg-[#d4f3ee] bg-clip-content dark:bg-[#073c34]" },
      "2": { picture: "bg-[#d9edff] bg-clip-content dark:bg-[#1b3452]" },
      "3": { picture: "bg-[#f9eaca] bg-clip-content dark:bg-[#413003]" },
      "4": { picture: "bg-[#f2e4ff] bg-clip-content dark:bg-[#3b294e]" },
    },
  },
  defaultVariants: { ground: "none" },
});
