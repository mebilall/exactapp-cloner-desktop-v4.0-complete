import { EventEmitter } from "node:events";
import WebSocket from "ws";

interface PendingCall {
  method: string;
  resolve: (value: any) => void;
  reject: (reason?: any) => void;
  timer: NodeJS.Timeout;
}

export type CdpEventHandler = (params: any, sessionId?: string) => void;

export class CdpClient extends EventEmitter {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, PendingCall>();
  private connected = false;

  public async connect(wsUrl: string, timeoutMs = 12000): Promise<void> {
    if (this.ws) {
      await this.close();
    }

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(wsUrl, {
        maxPayload: 256 * 1024 * 1024 // 256 MB for large script sources & DOM snapshots
      });
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error(`CDP WebSocket connection timed out after ${timeoutMs}ms: ${wsUrl}`));
      }, timeoutMs);

      ws.once("open", () => {
        clearTimeout(timer);
        this.ws = ws;
        this.connected = true;
        resolve();
      });

      ws.once("error", (err) => {
        clearTimeout(timer);
        if (!this.connected) {
          reject(err);
        }
      });

      ws.on("message", (raw) => {
        this.handleMessage(typeof raw === "string" ? raw : raw.toString("utf8"));
      });

      ws.on("close", () => {
        this.connected = false;
        for (const [, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error(`CDP socket closed while waiting for ${p.method}`));
        }
        this.pending.clear();
        this.emit("disconnected");
      });
    });
  }

  public isConnected(): boolean {
    return this.connected && this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  private handleMessage(jsonText: string): void {
    let msg: any;
    try {
      msg = JSON.parse(jsonText);
    } catch {
      return;
    }

    if (typeof msg.id === "number") {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) {
        pending.reject(
          new Error(`CDP ${pending.method} error (${msg.error.code}): ${msg.error.message}`)
        );
      } else {
        pending.resolve(msg.result ?? {});
      }
      return;
    }

    if (typeof msg.method === "string") {
      this.emit(msg.method, msg.params ?? {}, msg.sessionId);
      this.emit("*", msg.method, msg.params ?? {}, msg.sessionId);
    }
  }

  public send<T = any>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    timeoutMs = 20000
  ): Promise<T> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`Cannot send CDP ${method}: socket not open`));
    }
    const id = this.nextId++;
    const payload: Record<string, unknown> = { id, method, params };
    if (sessionId) {
      payload.sessionId = sessionId;
    }

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { method, resolve, reject, timer });
      this.ws!.send(JSON.stringify(payload), (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  public onEvent(method: string, handler: CdpEventHandler): () => void {
    this.on(method, handler);
    return () => this.off(method, handler);
  }

  public async close(): Promise<void> {
    this.connected = false;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error("CDP client closed"));
    }
    this.pending.clear();
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      await new Promise<void>((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) return resolve();
        ws.once("close", () => resolve());
        ws.close();
        setTimeout(() => {
          try {
            ws.terminate();
          } catch {
            // ignore
          }
          resolve();
        }, 500);
      });
    }
  }
}
