"use client";

import { Image } from "@/components/gelatin/image/image";
import {
  PERSON_FACE_HUES,
  personFaceCutoutUri,
  personFaceIndex,
} from "@/components/gelatin/avatar-engine/person-face-uri";

import { GeneratedAvatarFrame } from "./generated-avatar-frame";
import { generatedAvatarImage } from "./generated-avatar-variants";

const GROUNDS = ["0", "1", "2", "3", "4"] as const;

type PersonFaceProps = {
  className?: string;
  name: string;
  bare?: boolean;
  alt?: string;
  delay?: number;
};

export function PersonFace({ name, bare = false, alt = "", delay, className }: PersonFaceProps) {
  const slots = generatedAvatarImage({
    ground: bare ? "none" : GROUNDS[personFaceIndex(name) % PERSON_FACE_HUES],
  });
  return (
    <GeneratedAvatarFrame faceKey={name === "" ? null : name} delay={delay} className={className}>
      <Image
        src={personFaceCutoutUri(name)}
        alt={alt}
        draggable={false}
        layout="fullWidth"
        loading="eager"
        fade={false}
        placeholder="none"
        className={slots.picture()}
      />
    </GeneratedAvatarFrame>
  );
}
