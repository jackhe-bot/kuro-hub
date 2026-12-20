import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { apiDelete, apiGet, apiPost, apiPut } from "./api";
import { kuroSse } from "./sse";
import { applyTheme, getInitialTheme, type ThemeMode } from "./theme";
import type {
  AssistantNotificationsResponse,
  AuthStatus,
  HomeLayout,
  OverviewData,
  PluginsBootstrap,
} from "./types";

export type WorkspaceMode = "chat" | "work";

export const AI_SPACE_VIEWS = new Set([
  "agent-chat",
  "agent-inbox",
  "agent-schedules",
  "agent-artifacts",
  "agent-usage",
  "agent-settings",
  "agent-vault",
  "agent-digest",
]);

export const BUILTIN_VIEW_PLUGIN_MAP: Record<string, string> = {
  homepage: "portal",
  iconhub: "iconhub",
  notes: "personal-notes",
  ledger: "personal-ledger",
  pve: "pve",
  "vps-sub": "vps-sub",
  mesh: "mesh",
  openlucky: "openlucky",
  logs: "logs",
  "agent-vault": "vault",
};

export interface NavigateOptions {
  roomId?: string;
  tab?: string;
  pluginId?: string;
  replace?: boolean;
}

export interface ToastMessage {
  id: string;
  title: string;
  description?: string;
  tone?: "default" | "success" | "warning" | "error";
}

interface AppContextValue {
  booting: boolean;
  auth: AuthStatus | null;
  refreshAuth: () => Promise<AuthStatus | null>;
  logout: () => Promise<void>;

  bootstrap: PluginsBootstrap | null;
  refreshBootstrap: () => Promise<PluginsBootstrap | null>;
  isPluginEnabled: (pluginId: string) => boolean;

  overview: OverviewData | null;
  refreshOverview: () => Promise<OverviewData | null>;

  notifications: AssistantNotificationsResponse | null;
  refreshNotifications: () => Promise<AssistantNotificationsResponse | null>;
  markNotificationRead: (key?: string, all?: boolean) => Promise<void>;
  resolveNotification: (params: {
    resolution: "done" | "dismissed" | "reopen";
    key?: string;
    all?: boolean;
    triageLevel?: string;
  }) => Promise<void>;

  homeLayout: HomeLayout | null;
  saveHomeLayout: (layout: HomeLayout) => Promise<HomeLayout | null>;
  resetHomeLayout: () => Promise<HomeLayout | null>;

  theme: ThemeMode;
  setTheme: (t: ThemeMode) => void;
  toggleTheme: () => void;

  workspace: WorkspaceMode;
  currentView: string;
  activeRoomId: string;
  setActiveRoomId: (roomId: string) => void;
  navigate: (view: string, opts?: NavigateOptions) => void;
  switchWorkspace: (mode: WorkspaceMode) => void;

  unreadRoomsCount: number;
  unreadSchedulesCount: number;
  sseConnected: boolean;

  commandOpen: boolean;
  setCommandOpen: (open: boolean) => void;

  settingsOpen: boolean;
  settingsTab: string;
  openSettings: (tab?: string) => void;
  closeSettings: () => void;

  pluginConfigTarget: { pluginId?: string; tab?: string } | null;
  clearPluginConfigTarget: () => void;

  toasts: ToastMessage[];
  pushToast: (title: string, tone?: ToastMessage["tone"], description?: string) => void;
  dismissToast: (id: string) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

function parseHashRoute(): { view: string; roomId?: string } {
  const raw = window.location.hash.replace(/^#\/?/, "").trim();
  if (!raw) return { view: "home" };
  const [pathPart, queryPart] = raw.split("?");
  const params = new URLSearchParams(queryPart || "");
  const view = pathPart || "home";
  const roomId = params.get("room") || undefined;
  return { view, roomId };
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [booting, setBooting] = useState(true);
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [bootstrap, setBootstrap] = useState<PluginsBootstrap | null>(null);
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [notifications, setNotifications] = useState<AssistantNotificationsResponse | null>(null);
  const [theme, setThemeState] = useState<ThemeMode>(getInitialTheme);
  const [sseConnected, setSseConnected] = useState(false);

  const initialRoute = useMemo(() => parseHashRoute(), []);
  const [currentView, setCurrentView] = useState<string>(initialRoute.view);
  const [workspace, setWorkspace] = useState<WorkspaceMode>(() =>
    AI_SPACE_VIEWS.has(initialRoute.view) ? "chat" : "work"
  );
  const [activeRoomId, setActiveRoomId] = useState<string>(
    initialRoute.roomId || "room-assistant-main"
  );
  const lastAiViewRef = useRef<string>(
    AI_SPACE_VIEWS.has(initialRoute.view) ? initialRoute.view : "agent-chat"
  );
  const lastWorkViewRef = useRef<string>(
    AI_SPACE_VIEWS.has(initialRoute.view) ? "home" : initialRoute.view
  );

  const [unreadRoomsCount, setUnreadRoomsCount] = useState(0);
  const [unreadSchedulesCount, setUnreadSchedulesCount] = useState(0);
  const [commandOpen, setCommandOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState("general");
  const [pluginConfigTarget, setPluginConfigTarget] = useState<{
    pluginId?: string;
    tab?: string;
  } | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const pushToast = useCallback(
    (title: string, tone: ToastMessage["tone"] = "default", description?: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, title, description, tone }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((item) => item.id !== id));
      }, 3600);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const setTheme = useCallback((t: ThemeMode) => {
    setThemeState(t);
    applyTheme(t);
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => {
      const next: ThemeMode = prev === "dark" ? "light" : "dark";
      applyTheme(next);
      return next;
    });
  }, []);

  useEffect(() => {
    applyTheme(theme);
  }, []);

  const refreshAuth = useCallback(async () => {
    try {
      const data = await apiGet<AuthStatus>("/api/auth/status");
      setAuth(data);
      return data;
    } catch {
      return null;
    }
  }, []);

  const refreshBootstrap = useCallback(async () => {
    try {
      const data = await apiGet<PluginsBootstrap>("/api/plugins/bootstrap");
      setBootstrap(data);
      return data;
    } catch {
      return null;
    }
  }, []);

  const refreshOverview = useCallback(async () => {
    try {
      const data = await apiGet<OverviewData>("/api/overview");
      setOverview(data);
      return data;
    } catch {
      return null;
    }
  }, []);

  const refreshNotifications = useCallback(async () => {
    try {
      const data = await apiGet<AssistantNotificationsResponse>(
        "/api/assistant/notifications?includeRead=1&includeResolved=1&limit=60"
      );
      setNotifications(data);
      return data;
    } catch {
      return null;
    }
  }, []);

  const refreshAiBadges = useCallback(async () => {
    try {
      const [roomsRes, schedRes] = await Promise.all([
        apiGet<any>("/api/agent-chat/rooms").catch(() => null),
        apiGet<any>("/api/agent-chat/schedules").catch(() => null),
      ]);
      if (roomsRes) {
        const rooms = Array.isArray(roomsRes.rooms)
          ? roomsRes.rooms
          : Array.isArray(roomsRes)
            ? roomsRes
            : [];
        const totalUnread = rooms.reduce(
          (sum: number, r: any) => sum + Number(r.unreadCount || 0),
          0
        );
        setUnreadRoomsCount(totalUnread);
      }
      if (schedRes) {
        const count = Number(
          schedRes.unreadResultsCount ??
            schedRes.unreadCount ??
            (Array.isArray(schedRes.schedules)
              ? schedRes.schedules.reduce(
                  (s: number, it: any) => s + Number(it.unreadCount || 0),
                  0
                )
              : 0)
        );
        setUnreadSchedulesCount(count);
      }
    } catch {
      // ignore
    }
  }, []);

  const isPluginEnabled = useCallback(
    (pluginId: string) => {
      if (!bootstrap?.enabledPluginIds) return true;
      return bootstrap.enabledPluginIds.includes(pluginId);
    },
    [bootstrap]
  );

  const saveHomeLayout = useCallback(async (layout: HomeLayout) => {
    const res = await apiPut<{ ok: boolean; layout: HomeLayout }>("/api/home-layout", {
      layout,
    });
    if (res?.layout) {
      setBootstrap((prev) => (prev ? { ...prev, homeLayout: res.layout } : prev));
      return res.layout;
    }
    return null;
  }, []);

  const resetHomeLayout = useCallback(async () => {
    const res = await apiDelete<{ ok: boolean; layout: HomeLayout }>("/api/home-layout");
    if (res?.layout) {
      setBootstrap((prev) => (prev ? { ...prev, homeLayout: res.layout } : prev));
      return res.layout;
    }
    return null;
  }, []);

  const markNotificationRead = useCallback(
    async (key?: string, all?: boolean) => {
      await apiPost("/api/assistant/notifications/read", all ? { all: true } : { key });
      await refreshNotifications();
    },
    [refreshNotifications]
  );

  const resolveNotification = useCallback(
    async (params: {
      resolution: "done" | "dismissed" | "reopen";
      key?: string;
      all?: boolean;
      triageLevel?: string;
    }) => {
      const res = await apiPost<AssistantNotificationsResponse>(
        "/api/assistant/notifications/resolve",
        params
      );
      if (res && Array.isArray(res.items)) {
        setNotifications(res);
      } else {
        await refreshNotifications();
      }
    },
    [refreshNotifications]
  );

  const navigate = useCallback(
    (rawView: string, opts?: NavigateOptions) => {
      const resolved = bootstrap?.viewAliases?.[rawView] || rawView;
      if (resolved === "settings") {
        setSettingsTab(opts?.tab || "general");
        setSettingsOpen(true);
        return;
      }
      if (opts?.pluginId) {
        setPluginConfigTarget({ pluginId: opts.pluginId, tab: opts.tab });
      }
      if (opts?.roomId) {
        setActiveRoomId(opts.roomId);
      }

      const isDynamicChat = bootstrap?.views?.some(
        (v) => (v.view === resolved || v.id === resolved) && v.zone === "chat-sidebar"
      );
      const nextSpace: WorkspaceMode =
        AI_SPACE_VIEWS.has(resolved) || isDynamicChat ? "chat" : "work";

      setWorkspace(nextSpace);
      setCurrentView(resolved);
      if (nextSpace === "chat") {
        lastAiViewRef.current = resolved;
      } else {
        lastWorkViewRef.current = resolved;
      }

      const nextHash = opts?.roomId
        ? `#/${resolved}?room=${encodeURIComponent(opts.roomId)}`
        : `#/${resolved}`;
      if (window.location.hash !== nextHash) {
        if (opts?.replace) {
          window.history.replaceState(null, "", nextHash);
        } else {
          window.location.hash = nextHash;
        }
      }
    },
    [bootstrap]
  );

  const switchWorkspace = useCallback(
    (mode: WorkspaceMode) => {
      const targetView =
        mode === "chat"
          ? lastAiViewRef.current || "agent-chat"
          : lastWorkViewRef.current || "home";
      navigate(targetView);
    },
    [navigate]
  );

  const openSettings = useCallback((tab = "general") => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  }, []);

  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiPost("/api/auth/logout");
    } catch {
      // ignore
    }
    kuroSse.stop();
    setAuth((prev) => (prev ? { ...prev, authenticated: false, user: null } : null));
  }, []);

  // Initial bootstrap
  useEffect(() => {
    let active = true;
    (async () => {
      const status = await refreshAuth();
      if (!active) return;
      if (status?.authenticated && !status.setupRequired) {
        await Promise.all([
          refreshBootstrap(),
          refreshOverview(),
          refreshNotifications(),
          refreshAiBadges(),
        ]);
        if (active) kuroSse.start();
      }
      if (active) setBooting(false);
    })();
    return () => {
      active = false;
    };
  }, [refreshAuth, refreshBootstrap, refreshOverview, refreshNotifications, refreshAiBadges]);

  // SSE subscription & global shortcuts / events
  useEffect(() => {
    const unsubState = kuroSse.subscribeState(setSseConnected);
    const unsubEvents = kuroSse.subscribe(({ event }) => {
      if (
        event === "notifications_updated" ||
        event === "notification_created" ||
        event === "proactive_updated" ||
        event === "proposal_created" ||
        event === "proposal_updated"
      ) {
        refreshNotifications();
      }
      if (
        event === "rooms_changed" ||
        event === "room_updated" ||
        event === "room_deleted" ||
        event === "message_created" ||
        event === "schedules_changed"
      ) {
        refreshAiBadges();
      }
    });

    const onUnauthorized = () => {
      kuroSse.stop();
      setAuth((prev) => (prev ? { ...prev, authenticated: false, user: null } : null));
    };
    const onHashChange = () => {
      const parsed = parseHashRoute();
      if (parsed.roomId) setActiveRoomId(parsed.roomId);
      setCurrentView(parsed.view);
      setWorkspace(AI_SPACE_VIEWS.has(parsed.view) ? "chat" : "work");
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen((o) => !o);
      }
    };
    const onOpenSettings = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      openSettings(detail?.tab || "general");
    };
    const onOpenPluginConfig = (e: Event) => {
      const detail = (e as CustomEvent)?.detail;
      setPluginConfigTarget({ pluginId: detail?.pluginId, tab: detail?.tab });
      navigate("plugins");
    };
    const onPluginsUpdated = () => {
      refreshBootstrap();
    };

    window.addEventListener("homenet:unauthorized", onUnauthorized);
    window.addEventListener("hashchange", onHashChange);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("homenet:open-settings", onOpenSettings);
    window.addEventListener("kuro:open-plugin-config", onOpenPluginConfig);
    window.addEventListener("kuro:plugins-updated", onPluginsUpdated);

    const overviewInterval = window.setInterval(() => {
      if (!document.hidden && auth?.authenticated) {
        refreshOverview();
      }
    }, 60_000);

    return () => {
      unsubState();
      unsubEvents();
      window.removeEventListener("homenet:unauthorized", onUnauthorized);
      window.removeEventListener("hashchange", onHashChange);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("homenet:open-settings", onOpenSettings);
      window.removeEventListener("kuro:open-plugin-config", onOpenPluginConfig);
      window.removeEventListener("kuro:plugins-updated", onPluginsUpdated);
      window.clearInterval(overviewInterval);
    };
  }, [
    auth?.authenticated,
    navigate,
    openSettings,
    refreshAiBadges,
    refreshBootstrap,
    refreshNotifications,
    refreshOverview,
  ]);

  const value: AppContextValue = {
    booting,
    auth,
    refreshAuth,
    logout,
    bootstrap,
    refreshBootstrap,
    isPluginEnabled,
    overview,
    refreshOverview,
    notifications,
    refreshNotifications,
    markNotificationRead,
    resolveNotification,
    homeLayout: bootstrap?.homeLayout ?? null,
    saveHomeLayout,
    resetHomeLayout,
    theme,
    setTheme,
    toggleTheme,
    workspace,
    currentView,
    activeRoomId,
    setActiveRoomId,
    navigate,
    switchWorkspace,
    unreadRoomsCount,
    unreadSchedulesCount,
    sseConnected,
    commandOpen,
    setCommandOpen,
    settingsOpen,
    settingsTab,
    openSettings,
    closeSettings,
    pluginConfigTarget,
    clearPluginConfigTarget: () => setPluginConfigTarget(null),
    toasts,
    pushToast,
    dismissToast,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used within AppProvider");
  return ctx;
}
