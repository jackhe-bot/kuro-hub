import React, { Suspense } from "react";
import { AppProvider, BUILTIN_VIEW_PLUGIN_MAP, useApp } from "@/lib/app-context";
import { AppShell } from "@/components/app-shell";
import { EmptyBlock, PageFrame, PluginIframeView } from "@/components/page-kit";
import { Button, Spinner } from "@/components/ui";
import { AuthView } from "@/views/AuthView";
import { SettingsModal } from "@/views/SettingsModal";
import { GearIcon, PuzzlePieceIcon } from "@phosphor-icons/react";

const HomeView = React.lazy(() =>
  import("@/views/HomeView").then((m) => ({ default: m.HomeView }))
);
const AgentChatView = React.lazy(() =>
  import("@/views/AgentChatView").then((m) => ({ default: m.AgentChatView }))
);
const SchedulesView = React.lazy(() =>
  import("@/views/SchedulesView").then((m) => ({ default: m.SchedulesView }))
);
const PluginsView = React.lazy(() =>
  import("@/views/PluginsView").then((m) => ({ default: m.PluginsView }))
);
const AgentArtifactsView = React.lazy(() =>
  import("@/views/AgentArtifactsView").then((m) => ({ default: m.AgentArtifactsView }))
);
const AgentVaultView = React.lazy(() =>
  import("@/views/AgentVaultView").then((m) => ({ default: m.AgentVaultView }))
);
const AgentUsageView = React.lazy(() =>
  import("@/views/AgentUsageView").then((m) => ({ default: m.AgentUsageView }))
);
const InboxView = React.lazy(() =>
  import("@/views/InboxView").then((m) => ({ default: m.InboxView }))
);
const NotesView = React.lazy(() =>
  import("@/views/NotesView").then((m) => ({ default: m.NotesView }))
);
const LedgerView = React.lazy(() =>
  import("@/views/LedgerView").then((m) => ({ default: m.LedgerView }))
);
const HomepageView = React.lazy(() =>
  import("@/views/HomepageView").then((m) => ({ default: m.HomepageView }))
);
const IconHubView = React.lazy(() =>
  import("@/views/IconHubView").then((m) => ({ default: m.IconHubView }))
);
const PveView = React.lazy(() =>
  import("@/views/PveView").then((m) => ({ default: m.PveView }))
);
const VpsSubView = React.lazy(() =>
  import("@/views/VpsSubView").then((m) => ({ default: m.VpsSubView }))
);
const MeshView = React.lazy(() =>
  import("@/views/MeshView").then((m) => ({ default: m.MeshView }))
);
const OpenLuckyView = React.lazy(() =>
  import("@/views/OpenLuckyView").then((m) => ({ default: m.OpenLuckyView }))
);
const LogsView = React.lazy(() =>
  import("@/views/LogsView").then((m) => ({ default: m.LogsView }))
);

function ViewFallback() {
  return (
    <div className="flex h-64 items-center justify-center gap-2.5 text-sm text-muted-foreground">
      <Spinner />
      <span>正在加载视图...</span>
    </div>
  );
}

function ActiveViewRouter() {
  const { currentView, bootstrap, isPluginEnabled, navigate, openSettings } = useApp();

  // Check if view belongs to a disabled builtin plugin
  const mappedPluginId = BUILTIN_VIEW_PLUGIN_MAP[currentView];
  if (mappedPluginId && !isPluginEnabled(mappedPluginId)) {
    return (
      <PageFrame>
        <EmptyBlock
          icon={<PuzzlePieceIcon size={24} />}
          title="该功能插件当前已停用"
          description={`视图「${currentView}」所属插件（${mappedPluginId}）已关闭，启用后即可立即恢复使用。`}
          action={
            <Button onClick={() => navigate("plugins", { pluginId: mappedPluginId })}>
              前往插件中心启用
            </Button>
          }
        />
      </PageFrame>
    );
  }

  switch (currentView) {
    case "home":
      return <HomeView />;
    case "agent-chat":
      return <AgentChatView />;
    case "agent-inbox":
    case "inbox":
      return <InboxView />;
    case "agent-schedules":
      return <SchedulesView />;
    case "agent-artifacts":
      return <AgentArtifactsView />;
    case "agent-vault":
      return <AgentVaultView />;
    case "agent-usage":
      return <AgentUsageView />;
    case "agent-settings":
      return (
        <PageFrame>
          <EmptyBlock
            icon={<GearIcon size={24} />}
            title="AI 引擎与模型网关配置"
            description="所有引擎连接、路由策略、多协议模型网关与凭据设置已整合至全局系统设置弹窗。"
            action={
              <div className="flex gap-2">
                <Button onClick={() => openSettings("ai-engine")}>打开 AI 引擎配置</Button>
                <Button variant="outline" onClick={() => openSettings("model-gateway")}>
                  打开模型网关
                </Button>
              </div>
            }
          />
        </PageFrame>
      );
    case "plugins":
      return <PluginsView />;
    case "notes":
      return <NotesView />;
    case "ledger":
      return <LedgerView />;
    case "homepage":
    case "services":
      return <HomepageView />;
    case "iconhub":
      return <IconHubView />;
    case "pve":
    case "pve-usage":
      return <PveView />;
    case "vps-sub":
    case "routing-templates":
      return <VpsSubView />;
    case "mesh":
      return <MeshView />;
    case "openlucky":
      return <OpenLuckyView />;
    case "logs":
      return <LogsView />;
    default: {
      // Dynamic custom plugin view (iframe)
      const dyn = bootstrap?.views?.find(
        (v) => v.view === currentView || v.viewId === currentView || v.id === currentView
      );
      const iframeSrc = dyn?.iframe?.url || dyn?.iframe?.src || dyn?.render?.url;
      if (dyn && iframeSrc) {
        return <PluginIframeView src={iframeSrc} title={dyn.label || dyn.name || currentView} />;
      }
      return (
        <PageFrame>
          <EmptyBlock
            icon={<PuzzlePieceIcon size={24} />}
            title={`未找到视图：${currentView}`}
            description="该页面可能已被停用或尚未注册，你可以返回首页或前往插件中心查看。"
            action={
              <div className="flex gap-2">
                <Button onClick={() => navigate("home")}>返回首页</Button>
                <Button variant="outline" onClick={() => navigate("plugins")}>
                  打开插件中心
                </Button>
              </div>
            }
          />
        </PageFrame>
      );
    }
  }
}

function RootGate() {
  const { booting, auth } = useApp();

  if (booting) {
    return (
      <div className="flex min-h-svh flex-col items-center justify-center gap-3 bg-background text-muted-foreground">
        <div className="flex size-11 items-center justify-center rounded-2xl border border-border bg-card shadow-xs">
          <img src="/icon-128.png" alt="Kuro Hub" className="size-7 rounded-md" />
        </div>
        <div className="flex items-center gap-2 text-xs font-medium tracking-wide">
          <Spinner size="sm" />
          <span className="font-mono">KURO HUB · INITIALIZING</span>
        </div>
      </div>
    );
  }

  if (!auth?.authenticated || auth?.setupRequired) {
    return <AuthView />;
  }

  return (
    <AppShell settingsModal={<SettingsModal />}>
      <Suspense fallback={<ViewFallback />}>
        <ActiveViewRouter />
      </Suspense>
    </AppShell>
  );
}

export function App() {
  return (
    <AppProvider>
      <RootGate />
    </AppProvider>
  );
}
