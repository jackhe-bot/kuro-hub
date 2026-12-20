export const AGENT_CHAT_SSE_EVENTS = [
  "ready",
  "message_created",
  "message_updated",
  "message_delta",
  "message_handoff",
  "message_deleted",
  "room_updated",
  "room_deleted",
  "rooms_changed",
  "subagent_updated",
  "subagent_created",
  "subagent_done",
  "todos_updated",
  "notifications_updated",
  "notification_created",
  "proactive_updated",
  "proposal_created",
  "proposal_updated",
  "briefing_updated",
  "vault_request_created",
  "vault_request_resolved",
  "schedules_changed",
] as const;

export type SseEventName = (typeof AGENT_CHAT_SSE_EVENTS)[number] | string;

export interface SseEnvelope {
  event: SseEventName;
  data: any;
}

type Listener = (envelope: SseEnvelope) => void;
type StateListener = (connected: boolean) => void;

class KuroSseHub {
  private es: EventSource | null = null;
  private connected = false;
  private listeners = new Set<Listener>();
  private stateListeners = new Set<StateListener>();
  private reconnectTimer: number | null = null;
  private started = false;

  start() {
    if (this.started) return;
    this.started = true;
    this.connect();
  }

  stop() {
    this.started = false;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.es) {
      this.es.close();
      this.es = null;
    }
    this.setConnected(false);
  }

  isConnected() {
    return this.connected;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  subscribeState(fn: StateListener): () => void {
    this.stateListeners.add(fn);
    fn(this.connected);
    return () => {
      this.stateListeners.delete(fn);
    };
  }

  private setConnected(next: boolean) {
    if (this.connected === next) return;
    this.connected = next;
    this.stateListeners.forEach((fn) => fn(next));
    window.dispatchEvent(new CustomEvent("homenet:sse-state", { detail: { connected: next } }));
  }

  private emit(event: SseEventName, raw: string) {
    let data: any = raw;
    if (raw) {
      try {
        data = JSON.parse(raw);
      } catch {
        data = raw;
      }
    }
    const env: SseEnvelope = { event, data };
    this.listeners.forEach((fn) => {
      try {
        fn(env);
      } catch {
        // isolate subscriber errors
      }
    });
    window.dispatchEvent(
      new CustomEvent("homenet:sse-event", { detail: { type: event, ...(typeof data === "object" && data ? data : { data }) } })
    );
  }

  private connect() {
    if (!this.started) return;
    if (this.es) {
      this.es.close();
      this.es = null;
    }

    const es = new EventSource("/api/agent-chat/events", { withCredentials: true });
    this.es = es;

    es.onopen = () => {
      this.setConnected(true);
    };

    es.onmessage = (ev) => {
      this.emit("message", ev.data);
    };

    for (const evtName of AGENT_CHAT_SSE_EVENTS) {
      es.addEventListener(evtName, (ev: MessageEvent) => {
        if (evtName === "ready") {
          this.setConnected(true);
        }
        this.emit(evtName, ev.data);
      });
    }

    es.onerror = () => {
      this.setConnected(false);
      if (es.readyState === EventSource.CLOSED && this.started) {
        if (this.reconnectTimer === null) {
          this.reconnectTimer = window.setTimeout(() => {
            this.reconnectTimer = null;
            this.connect();
          }, 3000);
        }
      }
    };
  }
}

export const kuroSse = new KuroSseHub();
