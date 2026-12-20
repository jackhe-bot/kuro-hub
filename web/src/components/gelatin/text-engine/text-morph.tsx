"use client";

import { usePageLocale } from "@/components/gelatin/hooks/use-page-locale";
import { resolveClassName } from "@/components/gelatin/styles/resolve-class-name";
import { tv } from "@/components/gelatin/styles/tv";
import { type PartProps, usePart, usePrimitive } from "@ui-sdk/react/primitive";
import { useDeferredValue } from "react";

import type { TextMorphLook } from "./text-morph-look";
import { textMorph } from "./text-morph-primitive";
import { textPieceSize, textPieces } from "./text-split";

const textMorphVariants = tv({
  slots: {
    root: "relative inline-grid overflow-clip [overflow-clip-margin:0.25em]",
    reader: "sr-only",
    reserve: "invisible col-start-1 row-start-1 inline-flex",
    text: "col-start-1 row-start-1 inline-flex",
    piece: "relative inline-block whitespace-pre",
    exits: "pointer-events-none absolute inset-0",
  },
  variants: {
    size: {
      grapheme: { reserve: "whitespace-pre", text: "whitespace-pre" },
      word: { reserve: "flex-wrap whitespace-pre-wrap", text: "flex-wrap whitespace-pre-wrap" },
    },
  },
});

export type TextMorphProps = Omit<PartProps<"span">, "children"> & {
  children: string;
  look: TextMorphLook;
  by?: "grapheme" | "word";
  reserveWidthFor?: readonly string[];
  locale?: string;
  withinControl?: boolean;
};

function slotOf(name: string) {
  return { "data-slot": name };
}

function byOf(size: "grapheme" | "word") {
  return { "data-by": size };
}

export function TextMorph({
  children,
  look,
  by = "grapheme",
  reserveWidthFor,
  locale: localeProp,
  withinControl,
  className,
  ref,
  ...props
}: TextMorphProps) {
  const locale = usePageLocale(localeProp);
  const shown = useDeferredValue(children);
  const size = textPieceSize(shown, by);
  const pieces = textPieces(shown, size, locale);
  const reserved = [...new Set(reserveWidthFor)].map((text) => {
    return { text, pieces: textPieces(text, textPieceSize(text, by), locale) };
  });
  const handle = usePrimitive(textMorph, { look, withinControl });
  const slots = textMorphVariants({ size });
  const pieceClass = slots.piece();
  const label = usePart(handle, "label", {}, { className: slots.reader(), children }, "span");
  return usePart(
    handle,
    "root",
    {},
    {
      ...slotOf("text-morph"),
      ...byOf(size),
      ...props,
      ref,
      className: (state) => {
        return slots.root({ className: resolveClassName(className, state) });
      },
      children: (
        <>
          {label}
          {reserved.map((copy) => {
            return (
              <span key={copy.text} aria-hidden className={slots.reserve()}>
                {copy.pieces.map((piece) => {
                  return (
                    <span key={piece.key} className={pieceClass}>
                      {piece.text}
                    </span>
                  );
                })}
              </span>
            );
          })}
          <span {...slotOf("text-morph-text")} aria-hidden className={slots.text()}>
            {pieces.map((piece) => {
              return (
                <span key={piece.key} {...slotOf("text-morph-piece")} className={pieceClass}>
                  {piece.text}
                </span>
              );
            })}
          </span>
          <span {...slotOf("text-morph-exits")} aria-hidden className={slots.exits()} />
        </>
      ),
    },
    "span",
  );
}
