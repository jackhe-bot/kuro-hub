import { tv } from "./tv";

export const proseLink = tv({
  base: [
    "[&_a]:rounded-xs [&_a]:underline [&_a]:decoration-current/30 [&_a]:decoration-1 [&_a]:outline-none [&_a]:[text-underline-position:from-font]",
    "[&_a]:transition-[color,text-decoration-color] [&_a]:duration-(--duration-hover) [&_a]:ease-(--ease-hover)",
    "[&_a]:hover:text-foreground [&_a]:hover:decoration-current",
    "[&_a]:focus-visible:ring-3 [&_a]:focus-visible:ring-ring/50",
  ],
});
