import { hashText } from "@/components/gelatin/format/seeded-random";

import { FACE_SET } from "./face-pool.gen";

const FACE_FOLDER = `https://gelatinui.com/example-assets/faces/${FACE_SET}`;

const FACE_SALT = "87771";

type FacePool = Readonly<{
  kind: string;
  count: number;
  pins: Readonly<Record<string, number>>;
}>;

export function poolIndex(pool: FacePool, name: string) {
  const pin = Object.hasOwn(pool.pins, name) ? pool.pins[name] : undefined;
  return pin ?? hashText(`${FACE_SALT}${name}`) % pool.count;
}

export function poolFileUrl(pool: FacePool, index: number, ground: "light" | "dark" | "none") {
  const number = String(index + 1).padStart(3, "0");
  return `${FACE_FOLDER}/${pool.kind}-${number}${ground === "none" ? "" : `-${ground}`}.svg`;
}
