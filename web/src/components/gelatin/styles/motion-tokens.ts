import { clamp } from "@ui-sdk/core/number";

export type Bezier = [number, number, number, number];

export type MotionTokens = Readonly<{
  fast: number;
  base: number;
  slow: number;
  panel: number;
  easeOut: Bezier;
  easeInOut: Bezier;
  indicator: number;
  sheet: number;
  overlay: number;
  overlayExit: number;
  press: number;
  hover: number;
  fade: number;
  fadeExit: number;
  popup: number;
  popupExit: number;
  toast: number;
  toastExit: number;
  theme: number;
  reveal: number;
  revealExit: number;
  draw: number;
  burst: number;
  easePanel: Bezier;
  easeStandard: Bezier;
  easeMorph: Bezier;
  easeSine: Bezier;
}>;

export const MOTION_TOKENS: MotionTokens = {
  fast: 0.12,
  base: 0.18,
  slow: 0.28,
  panel: 0.26,
  indicator: 0.2,
  sheet: 0.3,
  overlay: 0.2,
  overlayExit: 0.15,
  press: 0.1,
  hover: 0.15,
  fade: 0.15,
  fadeExit: 0.09,
  popup: 0.15,
  popupExit: 0.12,
  toast: 0.3,
  toastExit: 0.15,
  theme: 0.45,
  reveal: 0.4,
  revealExit: 0.25,
  draw: 0.9,
  burst: 0.32,
  easeOut: [0.23, 1, 0.32, 1],
  easeInOut: [0.77, 0, 0.175, 1],
  easePanel: [0.2, 0.4, 0.2, 1],
  easeStandard: [0, 0, 0.2, 1],
  easeMorph: [0.2, 0.35, 0.45, 1],
  easeSine: [0.42, 0, 0.58, 1],
};

function seconds(style: CSSStyleDeclaration, name: string, fallback: number) {
  const value = style.getPropertyValue(name).trim();
  const parsed = Number.parseFloat(value);
  if (Number.isNaN(parsed)) {
    return fallback;
  }
  return value.endsWith("ms") ? parsed / 1000 : parsed;
}

function bezier(style: CSSStyleDeclaration, name: string, fallback: Bezier): Bezier {
  const [x1, y1, x2, y2] = (style.getPropertyValue(name).match(/-?\d*\.?\d+/gu) ?? []).map(Number);
  return x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined
    ? fallback
    : [x1, y1, x2, y2];
}

const documentTokens = new WeakMap<Document, MotionTokens>();

function tokensOf(style: CSSStyleDeclaration): MotionTokens {
  return {
    fast: seconds(style, "--duration-fast", MOTION_TOKENS.fast),
    base: seconds(style, "--duration-base", MOTION_TOKENS.base),
    slow: seconds(style, "--duration-slow", MOTION_TOKENS.slow),
    panel: seconds(style, "--duration-panel", MOTION_TOKENS.panel),
    indicator: seconds(style, "--duration-indicator", MOTION_TOKENS.indicator),
    sheet: seconds(style, "--duration-sheet", MOTION_TOKENS.sheet),
    overlay: seconds(style, "--duration-overlay", MOTION_TOKENS.overlay),
    overlayExit: seconds(style, "--duration-overlay-exit", MOTION_TOKENS.overlayExit),
    press: seconds(style, "--duration-press", MOTION_TOKENS.press),
    hover: seconds(style, "--duration-hover", MOTION_TOKENS.hover),
    fade: seconds(style, "--duration-fade", MOTION_TOKENS.fade),
    fadeExit: seconds(style, "--duration-fade-exit", MOTION_TOKENS.fadeExit),
    popup: seconds(style, "--duration-popup", MOTION_TOKENS.popup),
    popupExit: seconds(style, "--duration-popup-exit", MOTION_TOKENS.popupExit),
    toast: seconds(style, "--duration-toast", MOTION_TOKENS.toast),
    toastExit: seconds(style, "--duration-toast-exit", MOTION_TOKENS.toastExit),
    theme: seconds(style, "--duration-theme", MOTION_TOKENS.theme),
    reveal: seconds(style, "--duration-reveal", MOTION_TOKENS.reveal),
    revealExit: seconds(style, "--duration-reveal-exit", MOTION_TOKENS.revealExit),
    draw: seconds(style, "--duration-draw", MOTION_TOKENS.draw),
    burst: seconds(style, "--duration-burst", MOTION_TOKENS.burst),
    easeOut: bezier(style, "--ease-out-strong", MOTION_TOKENS.easeOut),
    easeInOut: bezier(style, "--ease-in-out-strong", MOTION_TOKENS.easeInOut),
    easePanel: bezier(style, "--ease-panel", MOTION_TOKENS.easePanel),
    easeStandard: bezier(style, "--ease-fade", MOTION_TOKENS.easeStandard),
    easeMorph: bezier(style, "--ease-morph", MOTION_TOKENS.easeMorph),
    easeSine: bezier(style, "--ease-sine", MOTION_TOKENS.easeSine),
  };
}

export function readMotionTokens(el: Element | null | undefined): MotionTokens {
  if (el === null || el === undefined) {
    return MOTION_TOKENS;
  }
  const doc = el.ownerDocument;
  const kept = documentTokens.get(doc);
  if (kept !== undefined) {
    return kept;
  }
  const style = getComputedStyle(doc.documentElement);
  const tokens = tokensOf(style);
  if (style.getPropertyValue("--duration-fast").trim() !== "") {
    documentTokens.set(doc, tokens);
  }
  return tokens;
}

export const MOTION_STAGGER = { enter: 0.03, exit: 0.02, counter: 0.045 } as const;

export function ms(duration: number) {
  return duration * 1000;
}

export function cssEase([x1, y1, x2, y2]: Bezier) {
  return `cubic-bezier(${x1}, ${y1}, ${x2}, ${y2})`;
}

export type SpringRole = "spatial" | "effects";

export const MOTION_SPRINGS = {
  island: { visualDuration: 0.4, bounce: 0.1501, role: "spatial" },
  follow: { visualDuration: 0.2342, bounce: 0.2845, role: "spatial" },
  glide: { visualDuration: 0.1979, bounce: 0, role: "spatial" },
  chartUpdate: { visualDuration: 0.4016, bounce: 0.0029, role: "spatial" },
  chartCursor: { visualDuration: 0.3023, bounce: 0.134, role: "spatial" },
  chartWindow: { visualDuration: 0.3903, bounce: 0, role: "spatial" },
  chartTrail: { visualDuration: 0.5236, bounce: 0, role: "spatial" },
  chartTooltip: { visualDuration: 0.3023, bounce: 0.2783, role: "spatial" },
  chartRoll: { visualDuration: 0.2618, bounce: 0.125, role: "spatial" },
  chartPanel: { visualDuration: 0.478, bounce: 0.0871, role: "spatial" },
  statusPop: { visualDuration: 0.2342, bounce: 0.3292, role: "spatial" },
  cursorFollow: { visualDuration: 0.2503, bounce: 0.1036, role: "spatial" },
  cursorBlob: { visualDuration: 0.6, bounce: 0.2, role: "spatial" },
  cursorRing: { visualDuration: 0.35, bounce: 0, role: "spatial" },
  cursorLight: { visualDuration: 0.25, bounce: 0, role: "spatial" },
  cursorSnap: { visualDuration: 0.2, bounce: 0, role: "spatial" },
  cursorSettle: { visualDuration: 0.3, bounce: 0, role: "spatial" },
  lensFollow: { visualDuration: 0.45, bounce: 0.3, role: "spatial" },
  lensStretch: { visualDuration: 0.5, bounce: 0.55, role: "spatial" },
  lensPop: { visualDuration: 0.35, bounce: 0.35, role: "spatial" },
  panelBounce: { visualDuration: 0.3075, bounce: 0.4128, role: "spatial" },
  jellyLead: { visualDuration: 0.2138, bounce: 0.061, role: "spatial" },
  jellyTrail: { visualDuration: 0.3247, bounce: 0.0697, role: "spatial" },
  pillLead: { visualDuration: 0.11, bounce: 0.2, role: "spatial" },
  pillTrail: { visualDuration: 0.24, bounce: 0.06, role: "spatial" },
  previewGlide: { visualDuration: 0.24, bounce: 0.18, role: "spatial" },
  previewTilt: { visualDuration: 0.42, bounce: 0.4, role: "spatial" },
  presenceBlend: { visualDuration: 0.6545, bounce: 0, role: "effects" },
  pageTurn: { visualDuration: 0.3903, bounce: 0, role: "spatial" },
  chartPop: { visualDuration: 0.2555, bounce: 0.3169, role: "spatial" },
  heatFollow: { visualDuration: 0.4275, bounce: 0.0202, role: "spatial" },
  elastic: { visualDuration: 0.2686, bounce: 0.5896, role: "spatial" },
  sway: { visualDuration: 0.3247, bounce: 0.5969, role: "spatial" },
  roll: { visualDuration: 0.2555, bounce: 0, role: "spatial" },
  clockTick: { visualDuration: 0.1745, bounce: 0.3, role: "spatial" },
  drift: { visualDuration: 0.476, bounce: 0, role: "spatial" },
  trailStretch: { visualDuration: 0.2555, bounce: 0.7072, role: "spatial" },
  companionPop: { visualDuration: 0.2138, bounce: 0.7142, role: "spatial" },
  companionMorph: { visualDuration: 0.2686, bounce: 0.3844, role: "spatial" },
  companionEnter: { visualDuration: 0.2555, bounce: 0.6096, role: "spatial" },
  pixelBounce: { visualDuration: 0.2927, bounce: 0.7485, role: "spatial" },
  counterRoll: { visualDuration: 0.24, bounce: 0.525, role: "spatial" },
  counterColumn: { visualDuration: 0.185, bounce: 0.135, role: "spatial" },
} as const satisfies Record<
  string,
  Readonly<{ visualDuration: number; bounce: number; role: SpringRole }>
>;

export type MotionSpringName = keyof typeof MOTION_SPRINGS;

export function spring(name: MotionSpringName) {
  const { visualDuration, bounce } = MOTION_SPRINGS[name];
  return { type: "spring", visualDuration, bounce } as const;
}

export function stepSpringOf(name: MotionSpringName) {
  const { visualDuration, bounce } = MOTION_SPRINGS[name];
  return stepSpringFrom(visualDuration, bounce);
}

export function stepSpringFrom(visualDuration: number, bounce: number) {
  const omega = (2 * Math.PI) / (1.2 * visualDuration);
  return { stiffness: omega * omega, damping: 2 * clamp(1 - bounce, 0.05, 1) * omega };
}
