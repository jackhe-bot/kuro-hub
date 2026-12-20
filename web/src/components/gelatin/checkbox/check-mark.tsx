import { tv } from "@/components/gelatin/styles/tv";

const checkMark = tv({
  slots: {
    root: "size-(--check-mark,0.75rem) overflow-visible fill-none stroke-current [stroke-linecap:round] [stroke-linejoin:round]",
    stroke: [
      "opacity-0 [stroke-dasharray:1] [stroke-dashoffset:1] [transition:opacity_75ms_var(--ease-fade),stroke-dashoffset_0s_75ms]",
      "data-shown:opacity-100 data-shown:[stroke-dashoffset:0] data-shown:[transition:stroke-dashoffset_var(--duration-base)_var(--ease-out-strong)]",
      "in-data-starting-style:data-shown:[stroke-dashoffset:1]",
    ],
  },
});

type CheckMarkProps = Readonly<{
  state: "checked" | "mixed" | "none";
  className?: string;
}>;

export function CheckMark({ state, className }: CheckMarkProps) {
  const slots = checkMark();
  return (
    <svg aria-hidden viewBox="0 0 16 16" strokeWidth={2} className={slots.root({ className })}>
      <path
        d="M2.5 9 6 12.5 14 4.5"
        pathLength={1}
        data-shown={state === "checked" ? "" : undefined}
        className={slots.stroke()}
      />
      <path
        d="M2.5 8h11"
        pathLength={1}
        data-shown={state === "mixed" ? "" : undefined}
        className={slots.stroke()}
      />
    </svg>
  );
}
