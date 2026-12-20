export const notCredential = {
  autoComplete: "off",
  "data-1p-ignore": "true",
  "data-lpignore": "true",
  "data-bwignore": "true",
  "data-form-type": "other",
  "data-protonpass-ignore": "true",
} as const;

export function autofill(autoComplete: string | undefined) {
  if (autoComplete === undefined) {
    return {};
  }
  return autoComplete === "off" ? notCredential : { autoComplete };
}
