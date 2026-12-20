export type FieldValidationMode = "onSubmit" | "onBlur" | "onChange";

export type Constrained = HTMLElement & {
  name: string;
  willValidate: boolean;
  validity: ValidityState;
  setCustomValidity: (message: string) => void;
  checkValidity: () => boolean;
};

export function isConstrained(element: Element): element is Constrained {
  return "setCustomValidity" in element && "checkValidity" in element && "name" in element;
}

export function controlOf(scope: Element, target: EventTarget | null): Constrained | null {
  if (!(target instanceof Element) || !isConstrained(target) || !target.willValidate) {
    return null;
  }
  return scope.contains(target) ? target : null;
}

function noFocus() {}

export function revealValidity(control: Constrained, keepFocus: boolean): void {
  if (!keepFocus) {
    control.checkValidity();
    return;
  }
  const active = control.ownerDocument.activeElement;
  Object.defineProperty(control, "focus", { value: noFocus, configurable: true });
  try {
    control.checkValidity();
  } finally {
    Reflect.deleteProperty(control, "focus");
  }
  if (active instanceof HTMLElement && control.ownerDocument.activeElement !== active) {
    active.focus({ preventScroll: true });
  }
}

export type FieldValidityState = Readonly<{
  valid: boolean | null;
  validity: ValidityState | null;
  value: string;
}>;
