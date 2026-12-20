import React, { useEffect, useMemo, useState } from "react";
import { apiGet, apiPost } from "@/lib/api";
import { BUILTIN_VIEW_PLUGIN_MAP, useApp } from "@/lib/app-context";
import { kuroSse } from "@/lib/sse";
import {
  Avatar,
  AvatarFallback,
  Badge,
  Button,
  Collapsible,
  CollapsibleChevron,
  CollapsibleContent,
  CollapsibleTrigger,
  Dot,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuList,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Kbd,
  SegmentedControl,
  SegmentedControlItem,
  Separator,
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
} from "@/components/ui";
import { CommandPalette } from "./command-palette";
import { NotificationsPopover } from "./notifications-popover";
import { ToastOverlay } from "./toast-overlay";
import {
  CalendarCheckIcon,
  ChartBarIcon,
  ChatCircleDotsIcon,
  CpuIcon,
  FileArchiveIcon,
  GearIcon,
  GlobeIcon,
  GraphIcon,
  HashIcon,
  HardDrivesIcon,
  HouseIcon,
  KeyIcon,
  MagnifyingGlassIcon,
  MoonIcon,
  NotebookIcon,
  PlusIcon,
  PuzzlePieceIcon,
  RobotIcon,
  ScrollIcon,
  ShieldCheckIcon,
  SignOutIcon,
  SparkleIcon,
  SunIcon,
  TrayIcon,
  UserCircleIcon,
  WalletIcon,
} from "@phosphor-icons/react";

interface NavDef {
  id: string;
  label: string;
  icon: React.ComponentType<any>;
  pluginId?: string;
}

const WORK_GROUPS: Array<{ id: string; label: string; items: NavDef[] }> = [
  {
    id: "portal-assets",
    label: "导航与图标",
    items: [
      { id: "homepage", label: "服务门户", icon: GlobeIcon, pluginId: "portal" },
      { id: "iconhub", label: "图标工作台", icon: SparkleIcon, pluginId: "iconhub" },
    ],
  },
  {
    id: "personal-space",
    label: "个人空间",
    items: [
      { id: "notes", label: "随手记", icon: NotebookIcon, pluginId: "personal-notes" },
      { id: "ledger", label: "往来账本", icon: WalletIcon, pluginId: "personal-ledger" },
    ],
  },
  {
    id: "net-compute",
    label: "网络与计算",
    items: [
      { id: "pve", label: "PVE 虚拟化", icon: CpuIcon, pluginId: "pve" },
      { id: "vps-sub", label: "VPS 订阅", icon: HardDrivesIcon, pluginId: "vps-sub" },
      { id: "mesh", label: "Mesh 组网", icon: GraphIcon, pluginId: "mesh" },
    ],
  },
  {
    id: "gateway-sec",
    label: "网关与安全",
    items: [
      { id: "openlucky", label: "反代与 WAF", icon: ShieldCheckIcon, pluginId: "openlucky" },
    ],
  },
];

const VIEW_TITLES: Record<string, string> = {
  home: "中枢首页",
  homepage: "服务导航门户",
  iconhub: "图标工作台",
  notes: "随手记",
  ledger: "往来账本",
  pve: "PVE 宿主机与虚拟化",
  "vps-sub": "VPS 与订阅监控",
  mesh: "Mesh 组网与路由规则",
  openlucky: "反代与 WAF 防护",
  logs: "系统与安全日志",
  plugins: "插件配置中心",
  "agent-chat": "AI 协同工作台",
  "agent-inbox": "收件箱与主动待办",
  "agent-schedules": "定时任务与巡检",
  "agent-artifacts": "产物文件中心",
  "agent-vault": "凭据保险库",
  "agent-usage": "模型额度与用量",
  "agent-settings": "AI 引擎配置",
  "agent-digest": "每日简报",
};

interface SidebarRoom {
  id: string;
  name: string;
  kind?: string;
  unreadCount?: number;
  runningCount?: number;
  archived?: boolean;
  pinned?: boolean;
}

export function AppShell({
  children,
  settingsModal,
}: {
  children: React.ReactNode;
  settingsModal?: React.ReactNode;
}) {
  const {
    auth,
    bootstrap,
    isPluginEnabled,
    workspace,
    currentView,
    activeRoomId,
    navigate,
    switchWorkspace,
    unreadRoomsCount,
    unreadSchedulesCount,
    notifications,
    sseConnected,
    theme,
    toggleTheme,
    setCommandOpen,
    openSettings,
    logout,
    pushToast,
  } = useApp();

  const [rooms, setRooms] = useState<SidebarRoom[]>([]);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem("homenet.navGroupCollapsed") || "{}");
    } catch {
      return {};
    }
  });

  // Load chat rooms for AI sidebar
  useEffect(() => {
    let active = true;
    const loadRooms = async () => {
      try {
        const res = await apiGet<any>("/api/agent-chat/rooms");
        const list: SidebarRoom[] = Array.isArray(res?.rooms)
          ? res.rooms
          : Array.isArray(res)
            ? res
            : [];
        if (active) setRooms(list.filter((r) => !r.archived && r.kind !== "subagent"));
      } catch {
        // ignore
      }
    };
    loadRooms();
    const unsub = kuroSse.subscribe(({ event }) => {
      if (
        event === "rooms_changed" ||
        event === "room_updated" ||
        event === "room_deleted" ||
        event === "message_created"
      ) {
        loadRooms();
      }
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  function toggleGroup(id: string) {
    setCollapsedGroups((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try {
        localStorage.setItem("homenet.navGroupCollapsed", JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }

  async function handleQuickNewChannel() {
    const name = window.prompt("新建 AI 协作群聊名称", "新协作讨论");
    if (!name || !name.trim()) return;
    try {
      const res = await apiPost<{ ok: boolean; room?: SidebarRoom }>("/api/agent-chat/rooms", {
        name: name.trim(),
      });
      if (res?.room?.id) {
        setRooms((prev) => [res.room!, ...prev.filter((r) => r.id !== res.room!.id)]);
        navigate("agent-chat", { roomId: res.room.id });
        pushToast(`已创建群聊「${res.room.name}」`, "success");
      }
    } catch (e: any) {
      pushToast(e?.message || "创建群聊失败", "error");
    }
  }

  // Dynamic custom plugin views (not builtin)
  const extraPanelViews = useMemo(() => {
    const builtinIds = new Set([
      "home",
      "logs",
      "plugins",
      "settings",
      ...Object.keys(BUILTIN_VIEW_PLUGIN_MAP),
      "agent-chat",
      "agent-inbox",
      "agent-schedules",
      "agent-artifacts",
      "agent-usage",
      "agent-settings",
      "agent-vault",
    ]);
    return (bootstrap?.views || []).filter((v) => {
      const vid = v.view || v.viewId || v.id;
      return (
        vid &&
        !builtinIds.has(vid) &&
        !v.hiddenInNav &&
        v.zone !== "hidden" &&
        v.zone !== "settings-tab" &&
        v.zone !== "chat-sidebar"
      );
    });
  }, [bootstrap]);

  const channels = useMemo(
    () => rooms.filter((r) => r.kind === "channel" || (r.id !== "room-assistant-main" && r.kind !== "assistant")),
    [rooms]
  );

  const inboxCount = notifications?.actionRequiredCount || notifications?.badgeCount || 0;
  const pageTitle =
    VIEW_TITLES[currentView] ||
    bootstrap?.views?.find((v) => v.view === currentView || v.id === currentView)?.label ||
    currentView;

  return (
    <SidebarProvider defaultOpen>
      <Sidebar variant="sidebar" collapsible="icon">
        <SidebarHeader className="gap-2.5 px-3 py-3">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => navigate(workspace === "chat" ? "agent-chat" : "home")}
              className="flex min-w-0 items-center gap-2.5 rounded-lg px-1 py-0.5 text-left transition-colors hover:bg-sidebar-accent"
            >
              <div className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-card shadow-xs">
                <img src="/icon-128.png" alt="Kuro Hub" className="size-5 rounded-sm" />
              </div>
              <div className="min-w-0 group-data-[collapsible=icon]:hidden">
                <div className="truncate text-sm font-semibold leading-none tracking-tight text-sidebar-foreground">
                  Kuro Hub
                </div>
                <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <Dot
                    tone={sseConnected ? "success" : "warning"}
                    size="sm"
                  />
                  <span>{sseConnected ? "实时已连接" : "重连中"}</span>
                </div>
              </div>
            </button>
          </div>

          <div className="group-data-[collapsible=icon]:hidden">
            <SegmentedControl
              value={workspace}
              onValueChange={(val: any) => {
                if (val === "chat" || val === "work") switchWorkspace(val);
              }}
              size="sm"
              fullWidth
            >
              <SegmentedControlItem value="work">控制面板</SegmentedControlItem>
              <SegmentedControlItem value="chat">
                <span className="inline-flex items-center gap-1.5">
                  AI 协同
                  {unreadRoomsCount + unreadSchedulesCount > 0 && (
                    <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 font-mono text-[10px] text-primary-foreground">
                      {unreadRoomsCount + unreadSchedulesCount}
                    </span>
                  )}
                </span>
              </SegmentedControlItem>
            </SegmentedControl>
          </div>
        </SidebarHeader>

        <SidebarContent className="px-2">
          {workspace === "work" ? (
            <>
              <SidebarGroup>
                <SidebarGroupContent>
                  <SidebarMenu>
                    <SidebarMenuItem>
                      <SidebarMenuButton
                        isActive={currentView === "home"}
                        tooltip="中枢首页"
                        onClick={() => navigate("home")}
                      >
                        <HouseIcon size={17} />
                        <span>中枢首页</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>

              {WORK_GROUPS.map((group) => {
                const visibleItems = group.items.filter(
                  (it) => !it.pluginId || isPluginEnabled(it.pluginId)
                );
                if (visibleItems.length === 0) return null;
                const open = !collapsedGroups[group.id];
                return (
                  <SidebarGroup key={group.id}>
                    <Collapsible open={open} onOpenChange={() => toggleGroup(group.id)}>
                      <SidebarGroupLabel className="px-2">
                        <CollapsibleTrigger className="flex w-full items-center justify-between text-xs font-medium text-muted-foreground hover:text-foreground">
                          <span>{group.label}</span>
                          <CollapsibleChevron />
                        </CollapsibleTrigger>
                      </SidebarGroupLabel>
                      <CollapsibleContent>
                        <SidebarGroupContent>
                          <SidebarMenu>
                            {visibleItems.map((item) => {
                              const Icon = item.icon;
                              return (
                                <SidebarMenuItem key={item.id}>
                                  <SidebarMenuButton
                                    isActive={currentView === item.id}
                                    tooltip={item.label}
                                    onClick={() => navigate(item.id)}
                                  >
                                    <Icon size={17} />
                                    <span>{item.label}</span>
                                  </SidebarMenuButton>
                                </SidebarMenuItem>
                              );
                            })}
                          </SidebarMenu>
                        </SidebarGroupContent>
                      </CollapsibleContent>
                    </Collapsible>
                  </SidebarGroup>
                );
              })}

              {extraPanelViews.length > 0 && (
                <SidebarGroup>
                  <SidebarGroupLabel>扩展插件视图</SidebarGroupLabel>
                  <SidebarGroupContent>
                    <SidebarMenu>
                      {extraPanelViews.map((v) => {
                        const vid = v.view || v.viewId || v.id;
                        return (
                          <SidebarMenuItem key={vid}>
                            <SidebarMenuButton
                              isActive={currentView === vid}
                              tooltip={v.label || v.name || vid}
                              onClick={() => navigate(vid)}
                            >
                              <PuzzlePieceIcon size={17} />
                              <span>{v.label || v.name || vid}</span>
                            </SidebarMenuButton>
                          </SidebarMenuItem>
                        );
                      })}
                    </SidebarMenu>
                  </SidebarGroupContent>
                </SidebarGroup>
              )}

              <SidebarGroup className="mt-auto">
                <SidebarGroupLabel>系统管理</SidebarGroupLabel>
                <SidebarGroupContent>
                  <SidebarMenu>
                    {isPluginEnabled("logs") && (
                      <SidebarMenuItem>
                        <SidebarMenuButton
                          isActive={currentView === "logs"}
                          tooltip="系统日志"
                          onClick={() => navigate("logs")}
                        >
                          <ScrollIcon size={17} />
                          <span>系统日志</span>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    )}
                    <SidebarMenuItem>
                      <SidebarMenuButton
                        isActive={currentView === "plugins"}
                        tooltip="插件中心"
                        onClick={() => navigate("plugins")}
                      >
                        <PuzzlePieceIcon size={17} />
                        <span>插件中心</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            </>
          ) : (
            <>
              <SidebarGroup>
                <SidebarGroupLabel>工作区</SidebarGroupLabel>
                <SidebarGroupContent>
                  <SidebarMenu>
                    <SidebarMenuItem>
                      <SidebarMenuButton
                        isActive={
                          currentView === "agent-chat" && activeRoomId === "room-assistant-main"
                        }
                        tooltip="主管家对话"
                        onClick={() =>
                          navigate("agent-chat", { roomId: "room-assistant-main" })
                        }
                      >
                        <RobotIcon size={17} />
                        <span>主管家 · 小黑</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                    <SidebarMenuItem>
                      <SidebarMenuButton
                        isActive={currentView === "agent-inbox"}
                        tooltip="收件箱"
                        onClick={() => navigate("agent-inbox")}
                      >
                        <TrayIcon size={17} />
                        <span>收件箱</span>
                        {inboxCount > 0 && (
                          <SidebarMenuBadge>{inboxCount}</SidebarMenuBadge>
                        )}
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                    <SidebarMenuItem>
                      <SidebarMenuButton
                        isActive={currentView === "agent-schedules"}
                        tooltip="定时巡检"
                        onClick={() => navigate("agent-schedules")}
                      >
                        <CalendarCheckIcon size={17} />
                        <span>定时任务</span>
                        {unreadSchedulesCount > 0 && (
                          <SidebarMenuBadge>{unreadSchedulesCount}</SidebarMenuBadge>
                        )}
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>

              <SidebarGroup>
                <div className="flex items-center justify-between px-2">
                  <SidebarGroupLabel className="px-0">群聊与会话</SidebarGroupLabel>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={handleQuickNewChannel}
                    aria-label="新建群聊"
                    className="group-data-[collapsible=icon]:hidden"
                  >
                    <PlusIcon size={14} />
                  </Button>
                </div>
                <SidebarGroupContent>
                  <SidebarMenu>
                    {channels.slice(0, 18).map((room) => (
                      <SidebarMenuItem key={room.id}>
                        <SidebarMenuButton
                          isActive={currentView === "agent-chat" && activeRoomId === room.id}
                          tooltip={room.name}
                          onClick={() => navigate("agent-chat", { roomId: room.id })}
                        >
                          {room.kind === "dm" ? (
                            <ChatCircleDotsIcon size={16} />
                          ) : (
                            <HashIcon size={16} />
                          )}
                          <span className="truncate">{room.name}</span>
                          {(room.unreadCount || 0) > 0 && (
                            <SidebarMenuBadge>{room.unreadCount}</SidebarMenuBadge>
                          )}
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    ))}
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>

              <SidebarGroup className="mt-auto">
                <SidebarGroupLabel>工具与资产</SidebarGroupLabel>
                <SidebarGroupContent>
                  <SidebarMenu>
                    <SidebarMenuItem>
                      <SidebarMenuButton
                        isActive={currentView === "agent-artifacts"}
                        tooltip="产物中心"
                        onClick={() => navigate("agent-artifacts")}
                      >
                        <FileArchiveIcon size={17} />
                        <span>产物中心</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                    {isPluginEnabled("vault") && (
                      <SidebarMenuItem>
                        <SidebarMenuButton
                          isActive={currentView === "agent-vault"}
                          tooltip="凭据保险库"
                          onClick={() => navigate("agent-vault")}
                        >
                          <KeyIcon size={17} />
                          <span>凭据保险库</span>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    )}
                    <SidebarMenuItem>
                      <SidebarMenuButton
                        isActive={currentView === "agent-usage"}
                        tooltip="模型额度与用量"
                        onClick={() => navigate("agent-usage")}
                      >
                        <ChartBarIcon size={17} />
                        <span>额度与用量</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                    <SidebarMenuItem>
                      <SidebarMenuButton
                        tooltip="系统与引擎设置"
                        onClick={() => openSettings("model-gateway")}
                      >
                        <GearIcon size={17} />
                        <span>引擎与设置</span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            </>
          )}
        </SidebarContent>

        <SidebarFooter className="border-t border-sidebar-border p-2">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <SidebarMenuButton className="w-full justify-start gap-2.5" />
              }
            >
              <Avatar className="size-6 shrink-0">
                <AvatarFallback className="text-xs font-semibold">
                  {(auth?.user?.username || "K").slice(0, 1).toUpperCase()}
                </AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1 text-left group-data-[collapsible=icon]:hidden">
                <div className="truncate text-xs font-medium text-sidebar-foreground">
                  {auth?.user?.username || "管理员"}
                </div>
                <div className="truncate text-[10px] text-muted-foreground">
                  {auth?.user?.role || "admin"}
                </div>
              </div>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start" className="w-52">
              <DropdownMenuLabel>账户与偏好</DropdownMenuLabel>
              <DropdownMenuList>
                <DropdownMenuItem onSelect={() => openSettings("account")}>
                  <UserCircleIcon size={15} />
                  <span>账号与安全</span>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => openSettings("general")}>
                  <GearIcon size={15} />
                  <span>系统设置</span>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={toggleTheme}>
                  {theme === "dark" ? <SunIcon size={15} /> : <MoonIcon size={15} />}
                  <span>切换为{theme === "dark" ? "浅色" : "深色"}模式</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => logout()}>
                  <SignOutIcon size={15} />
                  <span>退出登录</span>
                </DropdownMenuItem>
              </DropdownMenuList>
            </DropdownMenuContent>
          </DropdownMenu>
        </SidebarFooter>
        <SidebarRail />
      </Sidebar>

      <SidebarInset className="flex h-svh flex-col overflow-hidden">
        <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border bg-background px-3.5">
          <div className="flex min-w-0 items-center gap-2.5">
            <SidebarTrigger />
            <Separator orientation="vertical" className="h-4" />
            <h1 className="truncate text-sm font-semibold tracking-tight text-foreground">
              {pageTitle}
            </h1>
            {auth?.app?.demoMode && (
              <Badge variant="warning">演示模式</Badge>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setCommandOpen(true)}
              className="hidden h-8 gap-2 px-2.5 text-xs text-muted-foreground sm:inline-flex"
            >
              <MagnifyingGlassIcon size={14} />
              <span>搜索或跳转...</span>
              <Kbd className="ml-1">⌘K</Kbd>
            </Button>

            <NotificationsPopover />

            <Button
              variant="ghost"
              size="icon-sm"
              onClick={toggleTheme}
              aria-label="切换明暗主题"
            >
              {theme === "dark" ? <SunIcon size={17} /> : <MoonIcon size={17} />}
            </Button>

            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => openSettings("general")}
              aria-label="打开系统设置"
            >
              <GearIcon size={17} />
            </Button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-auto bg-background">
          {children}
        </div>
      </SidebarInset>

      <CommandPalette />
      {settingsModal}
      <ToastOverlay />
    </SidebarProvider>
  );
}
