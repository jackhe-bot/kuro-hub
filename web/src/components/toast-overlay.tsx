import { useApp } from "@/lib/app-context";
import { Button, cn } from "@/components/ui";
import {
  CheckCircleIcon,
  InfoIcon,
  WarningCircleIcon,
  XCircleIcon,
  XIcon,
} from "@phosphor-icons/react";

export function ToastOverlay() {
  const { toasts, dismissToast } = useApp();
  if (!toasts.length) return null;

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-full max-w-sm flex-col gap-2"
    >
      {toasts.map((t) => {
        const Icon =
          t.tone === "success"
            ? CheckCircleIcon
            : t.tone === "warning"
              ? WarningCircleIcon
              : t.tone === "error"
                ? XCircleIcon
                : InfoIcon;

        return (
          <div
            key={t.id}
            className={cn(
              "pointer-events-auto flex items-start gap-2.5 rounded-xl border border-border bg-popover px-3.5 py-2.5 text-sm text-popover-foreground shadow-lg",
              t.tone === "error" && "border-destructive/40"
            )}
          >
            <Icon
              size={18}
              weight="fill"
              className={cn(
                "mt-0.5 shrink-0",
                t.tone === "success" && "text-emerald-600 dark:text-emerald-400",
                t.tone === "warning" && "text-amber-600 dark:text-amber-400",
                t.tone === "error" && "text-destructive",
                (!t.tone || t.tone === "default") && "text-muted-foreground"
              )}
            />
            <div className="min-w-0 flex-1">
              <div className="font-medium leading-snug">{t.title}</div>
              {t.description && (
                <div className="mt-0.5 text-xs text-muted-foreground">{t.description}</div>
              )}
            </div>
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={() => dismissToast(t.id)}
              aria-label="关闭通知"
              className="shrink-0 text-muted-foreground"
            >
              <XIcon size={14} />
            </Button>
          </div>
        );
      })}
    </div>
  );
}
