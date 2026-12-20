import { useApp } from "@/lib/app-context";
import { fmtRelative } from "@/lib/format";
import {
  Badge,
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ScrollArea,
  Separator,
} from "@/components/ui";
import { BellIcon, CheckIcon, ChecksIcon, XIcon } from "@phosphor-icons/react";

export function NotificationsPopover() {
  const {
    notifications,
    markNotificationRead,
    resolveNotification,
    navigate,
    pushToast,
  } = useApp();

  const items = notifications?.items ?? [];
  const badgeCount = notifications?.badgeCount ?? notifications?.unreadCount ?? 0;

  async function handleMarkAllRead() {
    try {
      await markNotificationRead(undefined, true);
      pushToast("已将全部通知标记为已读", "success");
    } catch (e: any) {
      pushToast(e?.message || "操作失败", "error");
    }
  }

  async function handleResolve(key: string, resolution: "done" | "dismissed") {
    try {
      await resolveNotification({ key, resolution });
    } catch (e: any) {
      pushToast(e?.message || "操作失败", "error");
    }
  }

  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="通知中心"
            className="relative"
          />
        }
      >
        <BellIcon size={17} />
        {badgeCount > 0 && (
          <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 font-mono text-[10px] font-semibold text-destructive-foreground">
            {badgeCount > 99 ? "99+" : badgeCount}
          </span>
        )}
      </PopoverTrigger>
      <PopoverContent className="w-96 p-0" align="end">
        <div className="flex items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold">通知与待办提醒</span>
            {badgeCount > 0 && (
              <Badge variant="secondary" className="font-mono">
                {badgeCount}
              </Badge>
            )}
          </div>
          {items.length > 0 && (
            <Button variant="ghost" size="xs" onClick={handleMarkAllRead}>
              <ChecksIcon size={14} />
              全部已读
            </Button>
          )}
        </div>
        <Separator />
        <ScrollArea className="max-h-96">
          {items.length === 0 ? (
            <div className="py-10">
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>暂无待处理通知</EmptyTitle>
                  <EmptyDescription>系统运行平稳，新的告警或 AI 待办会实时推送到这里。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {items.slice(0, 20).map((it) => {
                const level = it.triageLevel || it.severity || "notice";
                const variant =
                  level === "action_required" || level === "critical" || level === "error"
                    ? "destructive"
                    : level === "alert" || level === "warning"
                      ? "warning"
                      : "secondary";
                return (
                  <div
                    key={it.key}
                    className="flex flex-col gap-1.5 px-4 py-3 transition-colors hover:bg-accent/50"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        className="text-left text-sm font-medium text-foreground hover:underline"
                        onClick={() => {
                          if (!it.read) markNotificationRead(it.key).catch(() => {});
                          if (it.roomId) {
                            navigate("agent-chat", { roomId: it.roomId });
                          } else if (it.targetView) {
                            navigate(it.targetView);
                          } else {
                            navigate("agent-inbox");
                          }
                        }}
                      >
                        {!it.read && (
                          <span className="mr-1.5 inline-block size-1.5 rounded-full bg-primary align-middle" />
                        )}
                        {it.title}
                      </button>
                      <Badge variant={variant} className="shrink-0">
                        {level === "action_required"
                          ? "需处理"
                          : level === "alert"
                            ? "告警"
                            : "提醒"}
                      </Badge>
                    </div>
                    {(it.summary || it.detail) && (
                      <p className="line-clamp-2 text-xs text-muted-foreground">
                        {it.summary || it.detail}
                      </p>
                    )}
                    <div className="flex items-center justify-between pt-0.5">
                      <span className="text-[11px] text-muted-foreground">
                        {fmtRelative(it.updatedAt || it.createdAt)}
                      </span>
                      <div className="flex items-center gap-1">
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => handleResolve(it.key, "done")}
                        >
                          <CheckIcon size={12} />
                          完成
                        </Button>
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => handleResolve(it.key, "dismissed")}
                        >
                          <XIcon size={12} />
                          忽略
                        </Button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </ScrollArea>
        <Separator />
        <div className="p-2">
          <Button
            variant="ghost"
            size="sm"
            className="w-full justify-center"
            onClick={() => navigate("agent-inbox")}
          >
            打开完整收件箱
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
