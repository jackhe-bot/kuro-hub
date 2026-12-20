import React from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Badge,
  CircularMeter,
  CircularMeterIndicator,
  CircularMeterTrack,
  CircularMeterValue,
  cn,
  Dot,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  Skeleton,
} from "@/components/ui";

export function PageFrame({
  children,
  className,
  fullBleed = false,
}: {
  children: React.ReactNode;
  className?: string;
  fullBleed?: boolean;
}) {
  return (
    <div
      className={cn(
        fullBleed
          ? "flex h-full min-h-0 flex-col"
          : "w-full space-y-4 px-4 py-3.5 md:px-5 md:py-4",
        className
      )}
    >
      {children}
    </div>
  );
}

export function PageHeader({
  title,
  description,
  badge,
  actions,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  badge?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-2 border-b border-border pb-3 sm:flex-row sm:items-center sm:justify-between",
        className
      )}
    >
      <div className="min-w-0 space-y-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold tracking-tight text-foreground">
            {title}
          </h2>
          {badge}
        </div>
        {description && (
          <p className="text-xs text-muted-foreground">{description}</p>
        )}
      </div>
      {actions && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">{actions}</div>
      )}
    </div>
  );
}

export function KpiStrip({
  children,
  columns = 4,
  className,
}: {
  children: React.ReactNode;
  columns?: 2 | 3 | 4 | 5;
  className?: string;
}) {
  const colsClass =
    columns === 2
      ? "sm:grid-cols-2"
      : columns === 3
        ? "sm:grid-cols-3"
        : columns === 5
          ? "sm:grid-cols-2 lg:grid-cols-5"
          : "sm:grid-cols-2 lg:grid-cols-4";
  return (
    <div
      className={cn(
        "grid grid-cols-1 divide-y divide-border overflow-hidden rounded-lg border border-border bg-card/50 sm:divide-x sm:divide-y-0",
        colsClass,
        className
      )}
    >
      {children}
    </div>
  );
}

export function KpiCard({
  label,
  value,
  hint,
  icon,
  tone = "default",
  onClick,
  className,
}: {
  label: React.ReactNode;
  value: React.ReactNode;
  hint?: React.ReactNode;
  icon?: React.ReactNode;
  tone?: "default" | "success" | "warning" | "destructive" | "info";
  onClick?: () => void;
  className?: string;
}) {
  const dotTone =
    tone === "success"
      ? "success"
      : tone === "warning"
        ? "warning"
        : tone === "destructive"
          ? "destructive"
          : tone === "info"
            ? "info"
            : undefined;

  return (
    <div
      onClick={onClick}
      className={cn(
        "flex items-center justify-between gap-3 px-3.5 py-2.5 transition-colors",
        onClick && "cursor-pointer hover:bg-accent/40",
        className
      )}
    >
      <div className="min-w-0 space-y-0.5">
        <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
          {dotTone && <Dot tone={dotTone} size="sm" />}
          <span className="truncate">{label}</span>
        </div>
        <div className="text-xl font-semibold leading-tight tracking-tight tabular-nums text-foreground">
          {value}
        </div>
        {hint && (
          <div className="truncate text-[11px] text-muted-foreground">{hint}</div>
        )}
      </div>
      {icon && (
        <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted/70 text-muted-foreground">
          {icon}
        </div>
      )}
    </div>
  );
}

export function ToolbarBar({
  left,
  right,
  className,
}: {
  left?: React.ReactNode;
  right?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between",
        className
      )}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">{left}</div>
      {right && <div className="flex shrink-0 flex-wrap items-center gap-1.5">{right}</div>}
    </div>
  );
}

export function SectionCard({
  title,
  description,
  action,
  footer,
  children,
  flush = false,
  className,
  contentClassName,
}: {
  title?: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
  size?: "default" | "sm";
  flush?: boolean;
  className?: string;
  contentClassName?: string;
}) {
  return (
    <section className={cn("min-w-0 space-y-2.5", className)}>
      {(title || description || action) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/80 pb-2">
          <div className="min-w-0 space-y-0.5">
            {title && (
              <h3 className="text-sm font-semibold tracking-tight text-foreground">
                {title}
              </h3>
            )}
            {description && (
              <p className="text-xs text-muted-foreground">{description}</p>
            )}
          </div>
          {action && <div className="flex shrink-0 items-center gap-1.5">{action}</div>}
        </div>
      )}
      <div
        className={cn(
          !flush && "min-w-0",
          contentClassName
        )}
      >
        {children}
      </div>
      {footer && (
        <div className="flex items-center justify-between border-t border-border/80 pt-2.5 text-xs text-muted-foreground">
          {footer}
        </div>
      )}
    </section>
  );
}

export function StatusPill({
  status,
  label,
  className,
}: {
  status: "success" | "warning" | "destructive" | "info" | "secondary";
  label: React.ReactNode;
  className?: string;
}) {
  return (
    <Badge variant={status} className={cn("gap-1.5", className)}>
      {status !== "secondary" && <Dot tone={status} size="sm" />}
      <span>{label}</span>
    </Badge>
  );
}

export function EmptyBlock({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("py-8", className)}>
      <Empty>
        <EmptyHeader>
          {icon && <EmptyMedia variant="icon">{icon}</EmptyMedia>}
          <EmptyTitle>{title}</EmptyTitle>
          {description && <EmptyDescription>{description}</EmptyDescription>}
        </EmptyHeader>
        {action && <EmptyContent>{action}</EmptyContent>}
      </Empty>
    </div>
  );
}

export function LoadingGrid({ count = 4 }: { count?: number }) {
  return (
    <div className="grid grid-cols-1 divide-y divide-border overflow-hidden rounded-lg border border-border sm:grid-cols-2 sm:divide-x sm:divide-y-0 lg:grid-cols-4">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="space-y-2 px-3.5 py-3">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-6 w-16" />
          <Skeleton className="h-3 w-28" />
        </div>
      ))}
    </div>
  );
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "确认",
  cancelLabel = "取消",
  destructive = false,
  busy = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{cancelLabel}</AlertDialogCancel>
          <AlertDialogAction
            variant={destructive ? "destructive" : "default"}
            disabled={busy}
            onClick={() => void onConfirm()}
          >
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function PluginIframeView({
  src,
  title,
}: {
  src: string;
  title: string;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <iframe
        src={src}
        title={title}
        className="h-full w-full flex-1 border-0 bg-background"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
      />
    </div>
  );
}

export function ArcGauge({
  value,
  label,
  sublabel,
  valueText,
  tone,
  unknown = false,
  className,
}: {
  value: number;
  label: string;
  sublabel?: string;
  valueText?: string;
  tone?: "default" | "success" | "warning" | "destructive" | "info" | "muted";
  unknown?: boolean;
  className?: string;
}) {
  const clamped = Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
  const resolvedTone =
    tone ??
    (unknown
      ? "muted"
      : clamped >= 85
        ? "destructive"
        : clamped >= 70
          ? "warning"
          : "info");
  const displayValue =
    valueText ?? (unknown ? "—" : `${clamped < 10 && clamped > 0 ? clamped.toFixed(1) : Math.round(clamped)}%`);

  return (
    <div className={cn("flex flex-col items-center gap-1 text-center", className)}>
      <CircularMeter
        value={unknown ? 0 : clamped}
        min={0}
        max={100}
        variant="full"
        size="lg"
        tone={resolvedTone}
        aria-label={`${label} ${displayValue}`}
        className="block"
      >
        <CircularMeterTrack>
          <CircularMeterIndicator />
          <CircularMeterValue className="font-mono text-xs font-semibold tabular-nums">
            {displayValue}
          </CircularMeterValue>
        </CircularMeterTrack>
      </CircularMeter>
      <div className="min-w-0 leading-tight">
        <div className="text-[11px] font-medium text-foreground">{label}</div>
        {sublabel && (
          <div className="max-w-[96px] truncate font-mono text-[10px] text-muted-foreground" title={sublabel}>
            {sublabel}
          </div>
        )}
      </div>
    </div>
  );
}
