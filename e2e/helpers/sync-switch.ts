// Cuts one browser's sync socket for real. Going offline alone can leave an open WebSocket.
import type { BrowserContext, WebSocketRoute } from '@playwright/test';

import { settings } from '../settings';

export async function syncSwitch(context: BrowserContext) {
  const sync = new URL(settings.syncUrl);
  const open = new Set<WebSocketRoute>();
  let blocked = false;

  await context.routeWebSocket(
    (url) => url.host === sync.host && url.pathname === sync.pathname,
    (socket) => {
      if (blocked) return void socket.close();
      // Messages pass both ways until one side is closed.
      open.add(socket).add(socket.connectToServer());
    },
  );

  return {
    async block(): Promise<void> {
      blocked = true;
      const sockets = [...open];
      open.clear();
      await Promise.all(sockets.map((socket) => socket.close()));
    },
    unblock(): void {
      blocked = false;
    },
  };
}
