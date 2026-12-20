"use client";

import {
  controlOf,
  type FieldValidityState,
  isConstrained,
} from "@/components/gelatin/controls/field-validation";
import { cn } from "@/components/gelatin/styles/cn";
import { type ReactNode, useState, type ComponentProps } from "react";

type FieldValidityProps = Omit<ComponentProps<"div">, "children" | "ref"> & {
  children: (state: FieldValidityState) => ReactNode;
};

const EMPTY: FieldValidityState = { valid: null, validity: null, value: "" };

function read(control: Element | null): FieldValidityState {
  if (control === null || !isConstrained(control)) {
    return EMPTY;
  }
  return {
    valid: control.validity.valid,
    validity: control.validity,
    value: "value" in control && typeof control.value === "string" ? control.value : "",
  };
}

export function FieldValidity({ children, className, ...props }: FieldValidityProps) {
  const [state, setState] = useState<FieldValidityState>(EMPTY);
  const watch = (node: HTMLDivElement | null) => {
    const field = node?.closest("[data-slot=field]");
    if (field === null || field === undefined) {
      return undefined;
    }
    const find = () => {
      return [...field.querySelectorAll("input, textarea, select")].find((element) => {
        return controlOf(field, element) !== null;
      });
    };
    const update = () => {
      const next = read(find() ?? null);
      setState((current) => {
        return current.valid === next.valid &&
          current.validity === next.validity &&
          current.value === next.value
          ? current
          : next;
      });
    };
    update();
    field.addEventListener("input", update);
    field.addEventListener("change", update);
    field.addEventListener("invalid", update, true);
    return () => {
      field.removeEventListener("input", update);
      field.removeEventListener("change", update);
      field.removeEventListener("invalid", update, true);
    };
  };
  return (
    <div
      data-slot="field-validity"
      className={cn("contents", className)}
      ref={watch}
      {...props}
    >
      {children(state)}
    </div>
  );
}
