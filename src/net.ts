import type { ClientMsg, ServerMsg } from '../shared/protocol';

export class Net {
  private ws: WebSocket | null = null;
  private queue: ClientMsg[] = [];
  connected = false;
  onMessage: (m: ServerMsg) => void = () => {};
  onOpen: () => void = () => {};
  onClose: () => void = () => {};

  connect() {
    this.disconnect();
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true;
      this.onOpen();
      for (const m of this.queue.splice(0, this.queue.length)) this.send(m);
    };
    ws.onmessage = (e) => {
      let parsed: ServerMsg;
      try {
        parsed = JSON.parse(String(e.data)) as ServerMsg;
      } catch {
        return;
      }
      try {
        this.onMessage(parsed);
      } catch (err) {
        console.error('[skyduel] message handler failed', parsed?.t, err);
      }
    };
    ws.onclose = () => {
      this.connected = false;
      this.onClose();
    };
    ws.onerror = () => {};
  }

  send(m: ClientMsg) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(m));
      return;
    }
    if (this.queue.length < 40) this.queue.push(m);
  }

  disconnect() {
    if (this.ws) {
      this.ws.onclose = null;
      try {
        this.ws.close();
      } catch {}
      this.ws = null;
    }
    this.connected = false;
  }
}
