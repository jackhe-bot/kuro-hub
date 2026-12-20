import { tv } from "./tv";

export const modalStack = tv({
  base: [
    "not-data-[presentation=sheet]:transition-[opacity,scale,translate]",
    "not-data-[presentation=sheet]:data-nested-open:[translate:0_calc(-8px*var(--dialog-stack,0))] not-data-[presentation=sheet]:data-nested-open:scale-[calc(1-0.04*var(--dialog-stack,0))]",
  ],
});
