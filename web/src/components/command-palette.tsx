import { useApp } from "@/lib/app-context";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandItemText,
  CommandList,
  CommandSeparator,
} from "@/components/ui";
import {
  ArrowsLeftRightIcon,
  CalendarCheckIcon,
  ChatCircleDotsIcon,
  CpuIcon,
  FileArchiveIcon,
  GearIcon,
  GlobeIcon,
  HouseIcon,
  KeyIcon,
  MoonIcon,
  NotebookIcon,
  PuzzlePieceIcon,
  ScrollIcon,
  ShieldCheckIcon,
  SignOutIcon,
  SunIcon,
  TrayIcon,
  WalletIcon,
} from "@phosphor-icons/react";

export function CommandPalette() {
  const {
    commandOpen,
    setCommandOpen,
    navigate,
    switchWorkspace,
    openSettings,
    theme,
    toggleTheme,
    logout,
    workspace,
  } = useApp();

  function run(fn: () => void) {
    setCommandOpen(false);
    fn();
  }

  return (
    <CommandDialog
      open={commandOpen}
      onOpenChange={setCommandOpen}
      title="快捷命令面板"
      description="快速跳转页面、切换空间或执行常用操作"
    >
      <Command>
        <CommandInput placeholder="搜索视图、AI 空间或系统命令..." />
        <CommandList>
          <CommandEmpty>未找到匹配的命令或视图</CommandEmpty>

          <CommandGroup>
            <CommandGroupLabel>AI 协同空间</CommandGroupLabel>
            <CommandItem onSelect={() => run(() => navigate("agent-chat", { roomId: "room-assistant-main" }))}>
              <ChatCircleDotsIcon size={16} />
              <CommandItemText>主管家会话 · AI 协同工作台</CommandItemText>
            </CommandItem>
            <CommandItem onSelect={() => run(() => navigate("agent-inbox"))}>
              <TrayIcon size={16} />
              <CommandItemText>收件箱与主动待办</CommandItemText>
            </CommandItem>
            <CommandItem onSelect={() => run(() => navigate("agent-schedules"))}>
              <CalendarCheckIcon size={16} />
              <CommandItemText>定时巡检与自动化任务</CommandItemText>
            </CommandItem>
            <CommandItem onSelect={() => run(() => navigate("agent-artifacts"))}>
              <FileArchiveIcon size={16} />
              <CommandItemText>产物文件中心</CommandItemText>
            </CommandItem>
            <CommandItem onSelect={() => run(() => navigate("agent-vault"))}>
              <KeyIcon size={16} />
              <CommandItemText>凭据保险库 (Vault)</CommandItemText>
            </CommandItem>
          </CommandGroup>

          <CommandSeparator />

          <CommandGroup>
            <CommandGroupLabel>中枢面板与个人空间</CommandGroupLabel>
            <CommandItem onSelect={() => run(() => navigate("home"))}>
              <HouseIcon size={16} />
              <CommandItemText>中枢首页</CommandItemText>
            </CommandItem>
            <CommandItem onSelect={() => run(() => navigate("homepage"))}>
              <GlobeIcon size={16} />
              <CommandItemText>服务导航门户</CommandItemText>
            </CommandItem>
            <CommandItem onSelect={() => run(() => navigate("notes"))}>
              <NotebookIcon size={16} />
              <CommandItemText>随手记</CommandItemText>
            </CommandItem>
            <CommandItem onSelect={() => run(() => navigate("ledger"))}>
              <WalletIcon size={16} />
              <CommandItemText>往来账本</CommandItemText>
            </CommandItem>
            <CommandItem onSelect={() => run(() => navigate("pve"))}>
              <CpuIcon size={16} />
              <CommandItemText>PVE 宿主机与虚拟化</CommandItemText>
            </CommandItem>
            <CommandItem onSelect={() => run(() => navigate("openlucky"))}>
              <ShieldCheckIcon size={16} />
              <CommandItemText>反代与 WAF 防护</CommandItemText>
            </CommandItem>
            <CommandItem onSelect={() => run(() => navigate("logs"))}>
              <ScrollIcon size={16} />
              <CommandItemText>系统与安全日志</CommandItemText>
            </CommandItem>
            <CommandItem onSelect={() => run(() => navigate("plugins"))}>
              <PuzzlePieceIcon size={16} />
              <CommandItemText>插件配置中心</CommandItemText>
            </CommandItem>
          </CommandGroup>

          <CommandSeparator />

          <CommandGroup>
            <CommandGroupLabel>系统操作</CommandGroupLabel>
            <CommandItem onSelect={() => run(() => switchWorkspace(workspace === "chat" ? "work" : "chat"))}>
              <ArrowsLeftRightIcon size={16} />
              <CommandItemText>
                切换到{workspace === "chat" ? "控制面板" : "AI 协同空间"}
              </CommandItemText>
            </CommandItem>
            <CommandItem onSelect={() => run(() => openSettings("general"))}>
              <GearIcon size={16} />
              <CommandItemText>打开系统设置</CommandItemText>
            </CommandItem>
            <CommandItem onSelect={() => run(toggleTheme)}>
              {theme === "dark" ? <SunIcon size={16} /> : <MoonIcon size={16} />}
              <CommandItemText>切换为{theme === "dark" ? "浅色" : "深色"}主题</CommandItemText>
            </CommandItem>
            <CommandItem onSelect={() => run(() => logout())}>
              <SignOutIcon size={16} />
              <CommandItemText>退出登录</CommandItemText>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}
