// A minimal Chrome DevTools Protocol client for driving Aura play's WebView2.
// Start Aura with WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<port>.

type Target = { type: string; url: string; webSocketDebuggerUrl: string };

export class CdpSocket {
  private nextId = 0;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

  private constructor(private ws: WebSocket) {
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(String(event.data));
      const waiter = msg.id === undefined ? undefined : this.pending.get(msg.id);
      if (!waiter) return;
      this.pending.delete(msg.id);
      if (msg.error) waiter.reject(new Error(`${msg.error.message} (${msg.error.code})`));
      else waiter.resolve(msg.result);
    });
    ws.addEventListener("close", () => {
      for (const w of this.pending.values()) w.reject(new Error("CDP socket closed"));
      this.pending.clear();
    });
  }

  static async open(url: string): Promise<CdpSocket> {
    const ws = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener("open", () => resolve(), { once: true });
      ws.addEventListener("error", () => reject(new Error(`cannot open ${url}`)), { once: true });
    });
    return new CdpSocket(ws);
  }

  call<T = any>(method: string, params: object = {}): Promise<T> {
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    this.ws.close();
  }
}

export class Cdp {
  private constructor(
    readonly page: CdpSocket,
    readonly browser: CdpSocket,
  ) {}

  static async connect(port: number): Promise<Cdp> {
    const base = `http://127.0.0.1:${port}`;
    const targets = (await (await fetch(`${base}/json`)).json()) as Target[];
    // The media-info window is a second page; the player is the other one.
    const page = targets.find((t) => t.type === "page" && !t.url.includes("mediainfo")) ?? targets[0];
    if (!page) throw new Error(`no page target on port ${port}`);
    const version = (await (await fetch(`${base}/json/version`)).json()) as { webSocketDebuggerUrl: string };
    return new Cdp(await CdpSocket.open(page.webSocketDebuggerUrl), await CdpSocket.open(version.webSocketDebuggerUrl));
  }

  /** Evaluate an expression in the page, awaiting promises; returns its JSON value. */
  async eval<T = any>(expression: string): Promise<T> {
    const r = await this.page.call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error(`page threw: ${d.exception?.description ?? d.text}`);
    }
    return r.result?.value as T;
  }

  /** Call a function written here in the page, with JSON arguments. It must not close over anything. */
  run<A extends unknown[], R>(fn: (...args: A) => R | Promise<R>, ...args: A): Promise<Awaited<R>> {
    return this.eval(`(${fn.toString()})(...${JSON.stringify(args)})`);
  }

  /** CPU seconds per WebView2 process type (browser, renderer, GPU, ...). */
  async cpuByType(): Promise<Record<string, number>> {
    const r = await this.browser.call<{ processInfo: Array<{ type: string; cpuTime: number }> }>("SystemInfo.getProcessInfo");
    const out: Record<string, number> = {};
    for (const p of r.processInfo) out[p.type] = (out[p.type] ?? 0) + p.cpuTime;
    return out;
  }

  close() {
    this.page.close();
    this.browser.close();
  }
}

export async function waitForCdp(port: number, timeoutMs = 30_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      // The endpoint answers before the player's page exists; wait for the page.
      const r = await fetch(`http://127.0.0.1:${port}/json`);
      const targets = r.ok ? ((await r.json()) as Target[]) : [];
      if (targets.some((t) => t.type === "page")) return;
    } catch {
      // not up yet
    }
    await Bun.sleep(250);
  }
  throw new Error(`no page on CDP port ${port} after ${timeoutMs} ms`);
}
