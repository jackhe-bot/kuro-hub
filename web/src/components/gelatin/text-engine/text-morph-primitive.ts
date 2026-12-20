import { cssEase, MOTION_STAGGER, readMotionTokens } from "@/components/gelatin/styles/motion-tokens";
import { observeDom } from "@/components/gelatin/styles/observe-dom";
import { observeSize } from "@/components/gelatin/styles/observe-size";
import { definePrimitive, isRTL } from "@ui-sdk/core";
import { createAtom } from "@xstate/store";

import { playSwap } from "./swap-motion";
import type { TextMorphLook } from "./text-morph-look";

export type TextMorphOptions = {
  look?: TextMorphLook;
  withinControl?: boolean;
};

const MAX_STAGGER_STEPS = 3;

type Place = Readonly<{ x: number; y: number }>;

type Layout = Readonly<{ width: number; height: number; line: number; places: Place[] }>;

function piecesOf(row: HTMLElement) {
  return [...row.querySelectorAll<HTMLElement>(":scope > [data-slot=text-morph-piece]")];
}

function layoutOf(root: HTMLElement, pieces: readonly HTMLElement[], rtl: boolean): Layout {
  const origin = root.getBoundingClientRect();
  let line = 0;
  const places = pieces.map((piece, index): Place => {
    const rect = piece.getBoundingClientRect();
    if (index === 0) {
      line = rect.height;
    }
    return {
      x: rtl ? origin.right - rect.right : rect.left - origin.left,
      y: rect.top - origin.top,
    };
  });
  const scaled = Math.abs(origin.width - root.offsetWidth) > 1;
  return { width: scaled ? root.offsetWidth : origin.width, height: origin.height, line, places };
}

type MorphFirst = Readonly<{ places: ReadonlyMap<HTMLElement, Place>; width: number }>;

const PIECE_SLIDE = "text-morph-slide";
const WIDTH_SLIDE = "text-morph-width";

function placesOf(pieces: readonly HTMLElement[], layout: Layout) {
  return new Map(
    pieces.map((piece, index) => {
      return [piece, layout.places[index] ?? { x: 0, y: 0 }];
    }),
  );
}

function slideOf(element: Element, id: string) {
  return element.getAnimations().find((run) => {
    return run.id === id;
  });
}

export const textMorph = definePrimitive({
  name: "text-morph",
  options: { look: "value", withinControl: "value" },
  state: (options: TextMorphOptions) => {
    return { withinControl: options.withinControl ?? false };
  },
  api: (context) => {
    return {
      look: () => {
        return context.options().look;
      },
    };
  },
  agent: {
    actions: [],
    shown: (state) => {
      return !state.withinControl;
    },
  },
  slots: (slot) => {
    return {
      label: slot({}),
      root: slot({
        bind: (el, part) => {
          const row = el.querySelector<HTMLElement>("[data-slot=text-morph-text]");
          const exits = el.querySelector<HTMLElement>("[data-slot=text-morph-exits]");
          if (row === null || exits === null) {
            return undefined;
          }
          const first = createAtom<MorphFirst>({ places: new Map(), width: 0 });
          const tokens = createAtom(() => {
            return readMotionTokens(el);
          });
          const record = () => {
            const pieces = piecesOf(row);
            const layout = layoutOf(el, pieces, isRTL(el));
            first.set({
              places: placesOf(pieces, layout),
              width: slideOf(el, WIDTH_SLIDE) === undefined ? layout.width : first.get().width,
            });
          };
          record();
          const morph = (records: MutationRecord[]) => {
            const look = part.api.look();
            const pieces = piecesOf(row);
            const { places, width } = first.get();
            const removed = new Set<HTMLElement>();
            for (const mutation of records) {
              for (const node of mutation.removedNodes) {
                if (node instanceof HTMLElement && !row.contains(node) && places.has(node)) {
                  removed.add(node);
                }
              }
            }
            if (look === undefined) {
              record();
              return;
            }
            const rtl = isRTL(el);
            const shown = layoutOf(el, pieces, rtl);
            const clocks = tokens.get();
            const slides = [...pieces, ...removed].flatMap((piece) => {
              const run = slideOf(piece, PIECE_SLIDE);
              return run === undefined ? [] : [{ piece, run }];
            });
            const widthSlide = slideOf(el, WIDTH_SLIDE);
            const running = slides.length > 0 || widthSlide !== undefined;
            const from = widthSlide === undefined ? width : shown.width;
            const moved = new Map<HTMLElement, Place>();
            for (const { piece } of slides) {
              const matrix = new DOMMatrixReadOnly(getComputedStyle(piece).transform);
              moved.set(piece, { x: matrix.m41, y: matrix.m42 });
            }
            for (const { run } of slides) {
              run.cancel();
            }
            widthSlide?.cancel();
            const laid = running ? layoutOf(el, pieces, rtl) : shown;
            const context = { rtl, tokens: clocks };
            const clock = look.slide(clocks);
            const slide = {
              id: PIECE_SLIDE,
              duration: clock.duration * 1000,
              easing: cssEase(clock.ease),
            };
            for (const [index, piece] of pieces.entries()) {
              const before = places.get(piece);
              const after = laid.places[index];
              if (before === undefined || after === undefined) {
                continue;
              }
              const offset = moved.get(piece) ?? { x: 0, y: 0 };
              const dx = (rtl ? after.x - before.x : before.x - after.x) + offset.x;
              const dy = before.y - after.y + offset.y;
              if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) {
                continue;
              }
              piece.animate(
                {
                  transform: [`translate(${String(dx)}px, ${String(dy)}px)`, "translate(0px, 0px)"],
                },
                slide,
              );
            }
            const oneLine = laid.height <= laid.line * 1.5;
            if (oneLine && from > 0 && laid.width > 0 && Math.abs(from - laid.width) >= 0.5) {
              el.animate(
                { width: [`${String(from)}px`, `${String(laid.width)}px`] },
                {
                  id: WIDTH_SLIDE,
                  duration: clocks.panel * 1000,
                  easing: cssEase(clocks.easePanel),
                },
              );
            }
            const leaving = [...removed];
            for (const node of leaving) {
              const place = places.get(node) ?? { x: 0, y: 0 };
              Object.assign(node.style, {
                position: "absolute",
                [rtl ? "right" : "left"]: `${String(place.x)}px`,
                top: `${String(place.y)}px`,
                transform: "",
              });
              exits.append(node);
              if (look.exitLine === true) {
                const line = el.ownerDocument.createElement("span");
                line.className =
                  "pointer-events-none absolute inset-x-0 top-[55%] h-[0.08em] origin-left rounded-full bg-current rtl:origin-right";
                node.append(line);
                line.animate(
                  { transform: ["scaleX(0)", "scaleX(1)"] },
                  {
                    duration: clocks.indicator * 1000,
                    easing: cssEase(clocks.easePanel),
                    fill: "both",
                  },
                );
              }
            }
            void playSwap(leaving, look.exit(context), { clear: false, tokens: clocks }).then(
              () => {
                for (const node of leaving) {
                  node.remove();
                }
                return undefined;
              },
            );
            const entering = pieces.filter((piece) => {
              return !places.has(piece);
            });
            void playSwap(
              entering,
              {
                ...look.enter(context),
                delays: entering.map((_, rank) => {
                  return (
                    Math.min(rank, look.staggerSteps ?? MAX_STAGGER_STEPS) *
                    (look.stagger ?? MOTION_STAGGER.enter)
                  );
                }),
              },
              { clear: true, tokens: clocks },
            );
            first.set({ places: placesOf(pieces, laid), width: laid.width });
          };
          const stopObserver = observeDom(row, { children: true }, morph);
          const stopSize = observeSize(row, record);
          return () => {
            stopObserver();
            stopSize();
            for (const piece of piecesOf(row)) {
              slideOf(piece, PIECE_SLIDE)?.cancel();
            }
            slideOf(el, WIDTH_SLIDE)?.cancel();
            exits.replaceChildren();
          };
        },
      }),
    };
  },
});
