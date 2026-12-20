import { createPointerKind } from "@ui-sdk/core";

export function isHoverPointer(event: Event | Readonly<{ pointerType: string }>): boolean {
  if (!("pointerType" in event)) {
    return false;
  }
  return event.pointerType === "mouse" || event.pointerType === "pen";
}

export const pointerKind = createPointerKind();

export function hasFineHoverPointer(): boolean {
  const { pointer, hover } = pointerKind.get();
  return hover === "hover" && pointer === "fine";
}
