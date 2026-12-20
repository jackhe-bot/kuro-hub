import { PERSON_FACE_PINS } from "./face-pool.gen";
import { poolFileUrl, poolIndex } from "./face-pool";

const PERSON_FACES = { kind: "person", count: 100, pins: PERSON_FACE_PINS } as const;

export const PERSON_FACE_HUES = 5;

export function personFaceIndex(name: string) {
  return poolIndex(PERSON_FACES, name);
}

export function personFaceUri(name: string, theme: "light" | "dark" = "light") {
  return poolFileUrl(PERSON_FACES, personFaceIndex(name), theme);
}

export function personFaceCutoutUri(name: string) {
  return poolFileUrl(PERSON_FACES, personFaceIndex(name), "none");
}
