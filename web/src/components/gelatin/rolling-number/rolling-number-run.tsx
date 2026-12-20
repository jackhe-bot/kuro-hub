"use client";

import { AnimatePresence } from "motion/react";

import { RollingNumberCell } from "./rolling-number-cell";
import type { RollingCell } from "./rolling-number-cells";
import type { RollingCellMotion } from "./rolling-number-motion";
import type { RollingStore } from "./rolling-number-store";

type RollingNumberRunProps = {
  cells: readonly RollingCell[];
  glyphs: readonly string[];
  store: RollingStore;
  motion: RollingCellMotion;
  entering: ReadonlySet<string>;
};

export function RollingNumberRun({
  cells,
  glyphs,
  store,
  motion,
  entering,
}: RollingNumberRunProps) {
  return (
    <AnimatePresence initial={false}>
      {cells.map((cell) => {
        return (
          <RollingNumberCell
            key={cell.key}
            cell={cell}
            glyphs={glyphs}
            store={store}
            motion={motion}
            enters={entering.has(cell.key)}
          />
        );
      })}
    </AnimatePresence>
  );
}
