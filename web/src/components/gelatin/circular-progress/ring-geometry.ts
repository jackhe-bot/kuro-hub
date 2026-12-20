export const RING_SIZES = {
  xs: { box: 16, stroke: 2 },
  sm: { box: 24, stroke: 3 },
  default: { box: 40, stroke: 4 },
  lg: { box: 64, stroke: 6 },
  xl: { box: 96, stroke: 8 },
} as const;

export type RingSize = keyof typeof RING_SIZES;

export type RingVariant = "full" | "half";

const SEGMENT_GAP = 2;

function svgNumber(number: number) {
  return Math.round(number * 1000) / 1000;
}

export function ringGeometry(size: RingSize, variant: RingVariant) {
  const { box, stroke } = RING_SIZES[size];
  const radius = (box - stroke) / 2;
  const center = box / 2;
  const full = variant === "full";
  return {
    box,
    stroke,
    full,
    height: full ? box : Math.ceil(center + stroke / 2),
    length: full ? 2 * Math.PI * radius : Math.PI * radius + stroke,
    path: full
      ? `M ${center} ${stroke / 2} A ${radius} ${radius} 0 1 1 ${center} ${box - stroke / 2} A ${radius} ${radius} 0 1 1 ${center} ${stroke / 2} Z`
      : `M ${stroke / 2} ${center} A ${radius} ${radius} 0 0 1 ${box - stroke / 2} ${center}`,
  };
}

export type RingGeometry = ReturnType<typeof ringGeometry>;

const CLOSED_PERCENT = 99.95;

export function ringDash(geometry: RingGeometry, percent: number) {
  if (geometry.full && percent >= CLOSED_PERCENT) {
    return {
      strokeDasharray: `${svgNumber(geometry.length)} 0`,
      strokeDashoffset: 0,
      strokeLinecap: "butt" as const,
      opacity: 1,
    };
  }
  const dash = Math.max(0, (percent / 100) * geometry.length - geometry.stroke);
  return {
    strokeDasharray: `${svgNumber(dash)} ${svgNumber(geometry.length)}`,
    strokeDashoffset: geometry.full ? svgNumber(-geometry.stroke / 2) : 0,
    strokeLinecap: "round" as const,
    opacity: percent > 0 ? 1 : 0,
  };
}

export function ringSegments(size: RingSize, variant: RingVariant, wanted: number | undefined) {
  if (wanted === undefined || !Number.isFinite(wanted) || wanted < 1) {
    return null;
  }
  const { box, stroke } = RING_SIZES[size];
  const full = variant === "full";
  const radius = (box - stroke) / 2;
  const center = box / 2;
  const gap = (stroke + SEGMENT_GAP) / radius;
  const sweep = full ? 2 * Math.PI : Math.PI;
  const fit = Math.floor(sweep / gap) + (full ? 0 : 1);
  const count = Math.max(1, Math.min(Math.round(wanted), fit));
  const arc = Math.max(0.001, full ? sweep / count - gap : (sweep - gap * (count - 1)) / count);
  const point = (angle: number) => {
    return `${svgNumber(center + radius * Math.cos(angle))} ${svgNumber(center + radius * Math.sin(angle))}`;
  };
  const step = full ? sweep / count : count > 1 ? (sweep - arc) / (count - 1) : 0;
  return Array.from({ length: count }, (_, index) => {
    const start = full ? -Math.PI / 2 + gap / 2 + index * step : Math.PI + index * step;
    return `M ${point(start)} A ${radius} ${radius} 0 ${arc > Math.PI ? 1 : 0} 1 ${point(start + arc)}`;
  });
}

export const INDETERMINATE_PERCENT = 25;
