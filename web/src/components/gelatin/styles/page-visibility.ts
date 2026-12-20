export function isPageVisible(doc: Document): boolean {
  return doc.visibilityState === "visible";
}

export function watchPageVisibility(doc: Document, onChange: (visible: boolean) => void) {
  const report = () => {
    onChange(isPageVisible(doc));
  };
  doc.addEventListener("visibilitychange", report);
  return () => {
    doc.removeEventListener("visibilitychange", report);
  };
}
