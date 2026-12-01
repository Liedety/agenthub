import { getHubUrl, getJwt } from "./client";

export interface HubEvent {
  type: string;
  project_id?: string;
  timestamp?: string;
  payload?: Record<string, unknown>;
}

export function connectUiWebSocket(
  onEvent: (ev: HubEvent) => void,
  onStateChange: (connected: boolean) => void
): () => void {
  let closed = false;
  let ws: WebSocket | null = null;
  let pingTimer: number | null = null;
  let reconnectTimer: number | null = null;

  const connect = () => {
    if (closed) return;
    const jwt = getJwt();
    if (!jwt) return;

    const base = getHubUrl().replace(/^http/, "ws");
    ws = new WebSocket(`${base}/ws/ui?token=${encodeURIComponent(jwt)}`);

    ws.onopen = () => {
      onStateChange(true);
      pingTimer = window.setInterval(() => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, 25000);
    };

    ws.onmessage = (msg) => {
      try {
        const data = JSON.parse(msg.data) as HubEvent;
        if (data.type !== "pong") {
          onEvent(data);
        }
      } catch {
        // Ignore malformed
      }
    };

    ws.onclose = () => {
      onStateChange(false);
      if (pingTimer !== null) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      if (!closed) {
        reconnectTimer = window.setTimeout(connect, 3000);
      }
    };

    ws.onerror = () => {
      ws?.close();
    };
  };

  connect();

  return () => {
    closed = true;
    if (pingTimer !== null) clearInterval(pingTimer);
    if (reconnectTimer !== null) clearTimeout(reconnectTimer);
    ws?.close();
  };
}
