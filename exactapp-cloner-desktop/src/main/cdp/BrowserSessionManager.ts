import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { CdpClient } from "./CdpClient";
import { SecretRedactor } from "../security/SecretRedactor";
import {
  DEEP_PAGE_BRIDGE_AND_EDITOR_PROBE_SOURCE,
  UI_DESIGN_CANVAS_AND_CSSOM_PROBE_SOURCE
} from "../probes/EmbeddedRuntimeProbes";
import type {
  BrowserChoice,
  CapturedCanvasSurfaceSnapshot,
  CapturedHttpExchange,
  CapturedIframeArtboardSnapshot,
  CapturedScriptAsset,
  CapturedSseEvent,
  CapturedStylesheetAsset,
  CapturedWasmAsset,
  CapturedWebSocketFrame,
  CdpDomSnapshotSummary,
  CdpTargetSummary,
  DomAndMotionViewSnapshot,
  IndexedDbDatabaseSnapshot,
  IndexedDbObjectStoreSnapshot
} from "../../shared/types";

interface InFlightHttp {
  requestId: string;
  startedMs: number;
  timestampIso: string;
  method: string;
  url: string;
  requestHeaders: Record<string, string>;
  requestBody?: string;
  resourceType: string;
  initiatorType?: string;
  initiatorUrl?: string;
  status?: number;
  statusText?: string;
  mimeType?: string;
  responseHeaders?: Record<string, string>;
  sessionId?: string;
}

export interface V8RawScriptCoverage {
  scriptId: string;
  url: string;
  sessionId?: string;
  targetType: CdpTargetSummary["type"];
  functions: Array<{
    functionName: string;
    isBlockCoverage: boolean;
    ranges: Array<{ startOffset: number; endOffset: number; count: number }>;
  }>;
}

const COMPUTED_STYLE_WHITELIST = [
  "display",
  "position",
  "flex-direction",
  "justify-content",
  "align-items",
  "gap",
  "grid-template-columns",
  "grid-template-rows",
  "width",
  "height",
  "padding",
  "margin",
  "background-color",
  "color",
  "font-family",
  "font-size",
  "font-weight",
  "border",
  "border-radius",
  "box-shadow",
  "z-index",
  "transform",
  "opacity"
];

export class BrowserSessionManager extends EventEmitter {
  private browserProcess: ChildProcess | null = null;
  public readonly cdp = new CdpClient();
  public readonly redactor = new SecretRedactor();

  private debugPort = 9222;
  private activePageUrl = "";
  private activePageTitle = "";
  private activeTargetId = "";
  private lastKnownCanvasSurfaceCount = 0;
  private lastKnownIframeCanvasCount = 0;

  // Target & session tracking (undefined sessionId = root page target)
  private readonly childSessions = new Map<string, CdpTargetSummary>();
  private readonly scripts = new Map<string, CapturedScriptAsset>();
  private readonly stylesheets = new Map<string, CapturedStylesheetAsset>();
  private readonly wasmAssets = new Map<string, CapturedWasmAsset>();
  private readonly inFlightHttp = new Map<string, InFlightHttp>();
  private readonly wsUrls = new Map<string, string>();

  public readonly allHttpExchanges: CapturedHttpExchange[] = [];
  public readonly allWsFrames: CapturedWebSocketFrame[] = [];
  public readonly allSseEvents: CapturedSseEvent[] = [];

  private activeSliceId: string | null = null;

  constructor(private readonly projectRoot: string, private readonly userDataDir: string) {
    super();
    this.setupCdpListeners();
  }

  public getDebugPort(): number {
    return this.debugPort;
  }

  public getActivePageInfo(): { url: string; title: string; targetId: string } {
    return {
      url: this.activePageUrl,
      title: this.activePageTitle,
      targetId: this.activeTargetId
    };
  }

  public getAttachedTargets(): CdpTargetSummary[] {
    const root: CdpTargetSummary = {
      targetId: this.activeTargetId || "root",
      type: "page",
      url: this.activePageUrl,
      title: this.activePageTitle
    };
    return [root, ...Array.from(this.childSessions.values())];
  }

  public getCapturedScripts(): CapturedScriptAsset[] {
    return Array.from(this.scripts.values());
  }

  public getCapturedStylesheets(): CapturedStylesheetAsset[] {
    return Array.from(this.stylesheets.values());
  }

  public getCapturedWasmAssets(): CapturedWasmAsset[] {
    return Array.from(this.wasmAssets.values());
  }

  public getLiveCanvasCounts(): { iframeCanvasCount: number; canvasSurfaceCount: number } {
    const oopIframes = Array.from(this.childSessions.values()).filter(
      (t) => t.type === "iframe"
    ).length;
    return {
      iframeCanvasCount: Math.max(oopIframes, this.lastKnownIframeCanvasCount),
      canvasSurfaceCount: this.lastKnownCanvasSurfaceCount
    };
  }

  public setActiveSliceId(sliceId: string | null): void {
    this.activeSliceId = sliceId;
  }

  /**
   * Phase 1: Launch standard Chrome or Edge cleanly with ZERO CDP connections,
   * ZERO proxy certificates, and ZERO injected scripts so the user can sign in normally.
   */
  public async launchCleanBrowser(options: {
    browser: BrowserChoice;
    executablePath: string;
    port: number;
    targetUrl: string;
    headless?: boolean;
  }): Promise<void> {
    this.debugPort = options.port;
    const profileDir = path.join(
      this.userDataDir,
      `browser-profile-${options.browser}-${options.port}`
    );
    fs.mkdirSync(profileDir, { recursive: true });

    const existing = await this.queryDebugTargets(options.port).catch(() => null);
    if (!existing) {
      const args = [
        `--user-data-dir=${profileDir}`,
        `--remote-debugging-port=${options.port}`,
        "--remote-debugging-address=127.0.0.1",
        "--no-first-run",
        "--no-default-browser-check"
      ];
      if (options.headless) {
        const headlessFlag = options.executablePath.includes("headless-shell")
          ? "--headless"
          : "--headless=new";
        args.push(headlessFlag, "--disable-gpu", "--window-size=1440,900");
        if (process.platform === "linux") {
          args.push("--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage");
        }
      }
      if (options.targetUrl) {
        args.push(options.targetUrl);
      }

      this.browserProcess = spawn(options.executablePath, args, {
        detached: !options.headless,
        stdio: "ignore"
      });
      if (!options.headless) {
        this.browserProcess.unref();
      }
    }

    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const list = await this.queryDebugTargets(options.port).catch(() => null);
      if (list && list.length > 0) {
        const page = this.pickBestPageTarget(list, options.targetUrl);
        if (page) {
          this.activePageUrl = page.url || options.targetUrl;
          this.activePageTitle = page.title || "Clean Browser Session";
          this.activeTargetId = page.id || "";
        }
        this.emit("stateChanged");
        return;
      }
      await new Promise((r) => setTimeout(r, 350));
    }

    throw new Error(
      `Browser did not expose local debug endpoint on 127.0.0.1:${options.port}. Close other instances sharing the profile or pick a free port.`
    );
  }

  public async queryDebugTargets(port = this.debugPort): Promise<any[]> {
    const resp = await fetch(`http://127.0.0.1:${port}/json/list`);
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} from 127.0.0.1:${port}/json/list`);
    }
    return (await resp.json()) as any[];
  }

  private pickBestPageTarget(targets: any[], preferredUrl?: string): any | null {
    const pages = targets.filter(
      (t) =>
        t.type === "page" &&
        typeof t.webSocketDebuggerUrl === "string" &&
        !String(t.url || "").startsWith("devtools://") &&
        !String(t.url || "").startsWith("chrome-extension://") &&
        !String(t.url || "").startsWith("edge://") &&
        !String(t.url || "").startsWith("chrome://")
    );

    if (preferredUrl && preferredUrl !== "https://") {
      const exact = pages.find((p) => String(p.url || "").startsWith(preferredUrl));
      if (exact) return exact;
      try {
        const prefHost = new URL(preferredUrl).hostname;
        const hostMatch = pages.find((p) => String(p.url || "").includes(prefHost));
        if (hostMatch) return hostMatch;
      } catch {
        // ignore
      }
    }

    // Prefer non-about:blank active workspace tabs
    const nonBlank = pages.find((p) => p.url && p.url !== "about:blank");
    return nonBlank || pages[0] || targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl) || null;
  }

  /**
   * Phase 2: Attach Inspector Mode to the logged-in page + auto-attach to all child Iframes & Workers,
   * install embedded runtime probes, and hydrate existing stylesheets, WASM modules, and canvas counts!
   */
  public async attachInspector(preferredUrl?: string): Promise<void> {
    const targets = await this.queryDebugTargets(this.debugPort);
    const chosen = this.pickBestPageTarget(targets, preferredUrl);
    if (!chosen || !chosen.webSocketDebuggerUrl) {
      throw new Error(`No inspectable page tab found on 127.0.0.1:${this.debugPort}`);
    }

    this.activeTargetId = chosen.id;
    this.activePageUrl = chosen.url || "";
    this.activePageTitle = chosen.title || "";
    this.childSessions.clear();

    await this.cdp.connect(chosen.webSocketDebuggerUrl);

    await this.enableDomainsForSession(undefined, "page");

    // Auto-attach to Cross-Origin Iframes (e.g. Webflow Designer artboard), Dedicated Workers, SharedWorkers, and Service Workers!
    await this.cdp
      .send("Target.setAutoAttach", {
        autoAttach: true,
        waitForDebuggerOnStart: false,
        flatten: true
      })
      .catch(() => undefined);

    await this.cdp
      .send("Target.setDiscoverTargets", { discover: true })
      .catch(() => undefined);

    // Register probes on future document navigations AND inject immediately into current live page
    await this.registerProbesOnNewDocument(undefined);
    await this.injectRuntimeProbes(undefined);
    await this.hydrateExistingPageAssets();

    this.emit("stateChanged");
  }

  /**
   * Soft-reloads the authenticated tab while CDP is attached so 100% of boot REST/GraphQL calls,
   * WebSocket handshakes, Web Workers, and WASM instantiations are recorded from t=0ms without losing login!
   */
  public async softReloadAndCaptureBoot(): Promise<void> {
    if (!this.cdp.isConnected()) {
      throw new Error("Attach Inspector first before running Soft-Reload Boot Capture.");
    }
    await this.registerProbesOnNewDocument(undefined);
    await this.cdp.send("Page.reload", { ignoreCache: false });
    await new Promise((r) => setTimeout(r, 2200));
    await this.injectRuntimeProbes(undefined);
    await this.hydrateExistingPageAssets();
    this.emit("stateChanged");
  }

  private async enableDomainsForSession(
    sessionId: string | undefined,
    targetType: CdpTargetSummary["type"]
  ): Promise<void> {
    await this.cdp.send("Runtime.enable", {}, sessionId).catch(() => undefined);
    await this.cdp.send("Debugger.enable", {}, sessionId).catch(() => undefined);
    await this.cdp.send("Profiler.enable", {}, sessionId).catch(() => undefined);
    await this.cdp
      .send(
        "Profiler.startPreciseCoverage",
        { callCount: true, detailed: true, allowTriggeredUpdates: false },
        sessionId
      )
      .catch(() => undefined);
    await this.cdp
      .send("Network.enable", { maxPostDataSize: 2 * 1024 * 1024 }, sessionId)
      .catch(() => undefined);

    if (targetType === "page" || targetType === "iframe") {
      await this.cdp.send("Page.enable", {}, sessionId).catch(() => undefined);
      await this.cdp.send("DOM.enable", {}, sessionId).catch(() => undefined);
      await this.cdp.send("CSS.enable", {}, sessionId).catch(() => undefined);
      await this.cdp.send("DOMSnapshot.enable", {}, sessionId).catch(() => undefined);
      await this.cdp.send("DOMStorage.enable", {}, sessionId).catch(() => undefined);
      await this.cdp.send("IndexedDB.enable", {}, sessionId).catch(() => undefined);
    }
  }

  private async registerProbesOnNewDocument(sessionId?: string): Promise<void> {
    await this.cdp
      .send(
        "Page.addScriptToEvaluateOnNewDocument",
        {
          source: `${UI_DESIGN_CANVAS_AND_CSSOM_PROBE_SOURCE}\n${DEEP_PAGE_BRIDGE_AND_EDITOR_PROBE_SOURCE}`
        },
        sessionId
      )
      .catch(() => undefined);
  }

  private async hydrateExistingPageAssets(): Promise<void> {
    const info = await this.evaluateInPage<{
      title: string;
      url: string;
      iframeCount: number;
      canvasCount: number;
      wasmUrls: string[];
    }>(`(() => {
      const wasmUrls = [];
      try {
        for (const e of performance.getEntriesByType("resource")) {
          if (e.name && (e.name.endsWith(".wasm") || e.initiatorType === "wasm")) {
            wasmUrls.push(e.name);
          }
        }
      } catch (_) {}
      return {
        title: document.title || "",
        url: location.href || "",
        iframeCount: document.querySelectorAll("iframe").length,
        canvasCount: document.querySelectorAll("canvas").length,
        wasmUrls
      };
    })()`);

    if (info) {
      if (info.title) this.activePageTitle = info.title;
      if (info.url) this.activePageUrl = info.url;
      this.lastKnownIframeCanvasCount = info.iframeCount;
      this.lastKnownCanvasSurfaceCount = info.canvasCount;

      // Opportunistically recover any pre-attach WASM binaries via in-page cached fetch
      for (const wUrl of (info.wasmUrls || []).slice(0, 6)) {
        const b64 = await this.evaluateInPage<string>(`(async () => {
          try {
            const r = await fetch(${JSON.stringify(wUrl)}, { cache: "force-cache" });
            if (!r.ok) return "";
            const ab = await r.arrayBuffer();
            const bytes = new Uint8Array(ab);
            let bin = "";
            for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
            return btoa(bin);
          } catch (_) { return ""; }
        })()`);
        if (b64) {
          this.registerWasmBuffer(wUrl, Buffer.from(b64, "base64"));
        }
      }
    }
  }

  private normalizeTargetType(rawType: string): CdpTargetSummary["type"] {
    if (rawType === "page") return "page";
    if (rawType === "iframe") return "iframe";
    if (rawType === "worker") return "worker";
    if (rawType === "shared_worker") return "shared_worker";
    if (rawType === "service_worker") return "service_worker";
    return "other";
  }

  private setupCdpListeners(): void {
    this.cdp.onEvent("Target.attachedToTarget", (params) => {
      const sid: string | undefined = params.sessionId;
      const info = params.targetInfo || {};
      if (!sid) return;
      const tType = this.normalizeTargetType(String(info.type || "other"));
      this.childSessions.set(sid, {
        targetId: String(info.targetId || sid),
        sessionId: sid,
        type: tType,
        url: String(info.url || ""),
        title: String(info.title || info.type || "")
      });
      void this.enableDomainsForSession(sid, tType).then(async () => {
        if (tType === "iframe") {
          await this.registerProbesOnNewDocument(sid);
          await this.injectRuntimeProbes(sid);
        }
        this.emit("stateChanged");
      });
    });

    this.cdp.onEvent("Target.detachedFromTarget", (params) => {
      if (params.sessionId) {
        this.childSessions.delete(params.sessionId);
        this.emit("stateChanged");
      }
    });

    this.cdp.onEvent("Page.frameNavigated", (params, sessionId) => {
      if (!sessionId && params.frame && !params.frame.parentId) {
        this.activePageUrl = String(params.frame.url || this.activePageUrl);
        void this.injectRuntimeProbes(undefined);
        this.emit("stateChanged");
      } else if (sessionId && params.frame) {
        void this.injectRuntimeProbes(sessionId);
      }
    });

    this.cdp.onEvent("Debugger.scriptParsed", (params, sessionId) => {
      void this.handleScriptParsed(params, sessionId);
    });

    // Capture live CSSOM / CSSStyleSheet rules across main page AND child iframes!
    this.cdp.onEvent("CSS.styleSheetAdded", (params, sessionId) => {
      void this.handleStyleSheetAdded(params?.header, sessionId);
    });

    // Native CDP Network HTTP capture
    this.cdp.onEvent("Network.requestWillBeSent", (params, sessionId) => {
      const req = params.request || {};
      const url = String(req.url || "");
      if (!url || url.startsWith("data:")) return;
      const key = `${sessionId || "root"}:${params.requestId}`;
      this.inFlightHttp.set(key, {
        requestId: String(params.requestId),
        startedMs: Date.now(),
        timestampIso: new Date().toISOString(),
        method: String(req.method || "GET"),
        url,
        requestHeaders: (req.headers || {}) as Record<string, string>,
        requestBody: typeof req.postData === "string" ? req.postData : undefined,
        resourceType: String(params.type || "Other"),
        initiatorType: params.initiator?.type,
        initiatorUrl: params.initiator?.url,
        sessionId
      });
    });

    this.cdp.onEvent("Network.responseReceived", (params, sessionId) => {
      const key = `${sessionId || "root"}:${params.requestId}`;
      const entry = this.inFlightHttp.get(key);
      const resp = params.response || {};
      if (!entry) return;
      entry.status = Number(resp.status || 200);
      entry.statusText = String(resp.statusText || "");
      entry.mimeType = String(resp.mimeType || "");
      entry.responseHeaders = (resp.headers || {}) as Record<string, string>;
      if (params.type) {
        entry.resourceType = String(params.type);
      }
    });

    this.cdp.onEvent("Network.loadingFinished", (params, sessionId) => {
      void this.finalizeHttpExchange(String(params.requestId), sessionId);
    });

    // Native CDP WebSocket capture
    this.cdp.onEvent("Network.webSocketCreated", (params) => {
      if (params.requestId && params.url) {
        this.wsUrls.set(String(params.requestId), this.redactor.redactUrl(String(params.url)));
      }
    });

    this.cdp.onEvent("Network.webSocketFrameSent", (params) => {
      this.recordWsFrame(String(params.requestId), "sent", params.response || {});
    });

    this.cdp.onEvent("Network.webSocketFrameReceived", (params) => {
      this.recordWsFrame(String(params.requestId), "received", params.response || {});
    });

    // Native CDP Server-Sent Events (SSE) capture
    this.cdp.onEvent("Network.eventSourceMessageReceived", (params, sessionId) => {
      const key = `${sessionId || "root"}:${params.requestId}`;
      const req = this.inFlightHttp.get(key);
      const sse: CapturedSseEvent = {
        requestId: String(params.requestId || ""),
        sliceId: this.activeSliceId || undefined,
        timestampIso: new Date().toISOString(),
        url: this.redactor.redactUrl(req?.url || this.activePageUrl),
        eventName: String(params.eventName || "message"),
        eventId: String(params.eventId || ""),
        data: this.redactor.redactString(String(params.data || ""))
      };
      this.allSseEvents.push(sse);
      this.emit("sseCaptured", sse);
    });
  }

  private async handleStyleSheetAdded(header: any, sessionId?: string): Promise<void> {
    if (!header || !header.styleSheetId) return;
    const styleSheetId = String(header.styleSheetId);
    const sourceUrl = String(header.sourceURL || "");
    if (sourceUrl.startsWith("chrome-extension://") || sourceUrl.startsWith("devtools://")) return;

    const targetMeta = sessionId ? this.childSessions.get(sessionId) : undefined;
    const targetType: "page" | "iframe" = targetMeta?.type === "iframe" ? "iframe" : "page";

    try {
      const res = await this.cdp.send<{ text?: string }>(
        "CSS.getStyleSheetText",
        { styleSheetId },
        sessionId,
        8000
      );
      const cssText = String(res.text || "");
      const key = `${sessionId || "root"}:${styleSheetId}`;
      this.stylesheets.set(key, {
        styleSheetId: key,
        sessionId,
        targetType,
        frameId: header.frameId ? String(header.frameId) : undefined,
        sourceUrl: sourceUrl || `constructed://${targetType}/${styleSheetId}.css`,
        origin: String(header.origin || "regular"),
        isInline: Boolean(header.isInline),
        isConstructed: Boolean(header.isConstructed || !sourceUrl),
        cssText,
        ruleCount: Number(header.length || cssText.split("}").length - 1)
      });
      this.emit("stateChanged");
    } catch {
      // Sheet may have been detached
    }
  }

  /**
   * Re-fetches live CSS text for constructed / mutable stylesheets (critical for visual editors
   * like Webflow Designer that mutate CSSStyleSheet rules dynamically when editing inspector values!).
   */
  public async refreshAllStylesheetTexts(): Promise<CapturedStylesheetAsset[]> {
    for (const [key, sheet] of this.stylesheets.entries()) {
      const rawId = key.includes(":") ? key.split(":").slice(1).join(":") : sheet.styleSheetId;
      try {
        const res = await this.cdp.send<{ text?: string }>(
          "CSS.getStyleSheetText",
          { styleSheetId: rawId },
          sheet.sessionId,
          5000
        );
        if (typeof res.text === "string" && res.text.length >= sheet.cssText.length) {
          sheet.cssText = res.text;
        }
      } catch {
        // ignore detached stylesheet
      }
    }
    return this.getCapturedStylesheets();
  }

  private async handleScriptParsed(params: any, sessionId?: string): Promise<void> {
    const scriptId = String(params.scriptId || "");
    const url = String(params.url || "");
    if (!scriptId) return;
    if (url.startsWith("chrome-extension://") || url.startsWith("devtools://")) return;

    const targetMeta = sessionId ? this.childSessions.get(sessionId) : undefined;
    const targetType: CdpTargetSummary["type"] = targetMeta ? targetMeta.type : "page";
    const targetUrl = targetMeta ? targetMeta.url : this.activePageUrl;

    if (params.scriptLanguage === "WebAssembly") {
      try {
        const res = await this.cdp.send<{ scriptSource?: string; bytecode?: string }>(
          "Debugger.getScriptSource",
          { scriptId },
          sessionId
        );
        if (res.bytecode) {
          const buf = Buffer.from(res.bytecode, "base64");
          this.registerWasmBuffer(url || `wasm://script-${scriptId}.wasm`, buf);
        }
      } catch {
        // ignore
      }
      return;
    }

    if (!url) return;

    try {
      const res = await this.cdp.send<{ scriptSource?: string }>(
        "Debugger.getScriptSource",
        { scriptId },
        sessionId
      );
      const source = String(res.scriptSource || "");
      if (
        !source ||
        source.includes("__ExactAppPageBridgeV4Installed") ||
        source.includes("__v4UiAnalyzerInstalled")
      ) {
        return;
      }

      const sha256 = crypto.createHash("sha256").update(source).digest("hex");
      const rawMapUrl = params.sourceMapURL ? String(params.sourceMapURL) : undefined;
      let resolvedMapUrl: string | undefined;
      let rawSourceMapJson: string | undefined;

      if (rawMapUrl) {
        if (rawMapUrl.startsWith("data:application/json")) {
          const commaIdx = rawMapUrl.indexOf(",");
          if (commaIdx !== -1) {
            const meta = rawMapUrl.slice(0, commaIdx);
            const data = rawMapUrl.slice(commaIdx + 1);
            rawSourceMapJson = meta.includes(";base64")
              ? Buffer.from(data, "base64").toString("utf8")
              : decodeURIComponent(data);
            resolvedMapUrl = "inline:data-uri";
          }
        } else {
          try {
            resolvedMapUrl = url ? new URL(rawMapUrl, url).toString() : rawMapUrl;
            if (resolvedMapUrl.startsWith("http://") || resolvedMapUrl.startsWith("https://")) {
              const mapResp = await fetch(resolvedMapUrl, { signal: AbortSignal.timeout(5000) });
              if (mapResp.ok) {
                const txt = await mapResp.text();
                if (txt.trim().startsWith("{") && txt.includes('"mappings"')) {
                  rawSourceMapJson = txt;
                }
              }
            }
          } catch {
            // Opportunistic source map lookup
          }
        }
      }

      const key = `${sessionId || "root"}:${scriptId}`;
      this.scripts.set(key, {
        scriptId: key,
        targetType,
        targetUrl,
        url: url || `inline://${targetType}/script-${scriptId}.js`,
        source,
        byteLength: Buffer.byteLength(source, "utf8"),
        sha256,
        sourceMapUrl: resolvedMapUrl,
        rawSourceMapJson
      });
      this.emit("scriptCaptured");
    } catch {
      // Script may have been garbage-collected
    }
  }

  public registerWasmBuffer(url: string, buf: Buffer): void {
    if (
      buf.length < 8 ||
      buf[0] !== 0x00 ||
      buf[1] !== 0x61 ||
      buf[2] !== 0x73 ||
      buf[3] !== 0x6d
    ) {
      return;
    }
    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    if (this.wasmAssets.has(sha256)) return;
    this.wasmAssets.set(sha256, {
      id: `wasm-${sha256.slice(0, 12)}`,
      url: this.redactor.redactUrl(url),
      byteLength: buf.length,
      sha256,
      rawBytesBase64: buf.toString("base64")
    });
    this.emit("wasmCaptured");
  }

  private async finalizeHttpExchange(requestId: string, sessionId?: string): Promise<void> {
    const key = `${sessionId || "root"}:${requestId}`;
    const entry = this.inFlightHttp.get(key);
    if (!entry) return;
    this.inFlightHttp.delete(key);

    const mime = (entry.mimeType || "").toLowerCase();
    let responseBody: string | undefined;

    const isWasm = mime.includes("application/wasm") || entry.url.toLowerCase().endsWith(".wasm");
    const isTextOrApi =
      mime.includes("json") ||
      mime.includes("graphql") ||
      mime.includes("text/") ||
      mime.includes("xml") ||
      mime.includes("javascript") ||
      entry.resourceType === "XHR" ||
      entry.resourceType === "Fetch";

    if (isWasm || isTextOrApi) {
      try {
        const bodyRes = await this.cdp.send<{ body: string; base64Encoded: boolean }>(
          "Network.getResponseBody",
          { requestId },
          sessionId,
          8000
        );
        if (isWasm && bodyRes.body) {
          const buf = bodyRes.base64Encoded
            ? Buffer.from(bodyRes.body, "base64")
            : Buffer.from(bodyRes.body, "binary");
          this.registerWasmBuffer(entry.url, buf);
        } else if (bodyRes.body) {
          const decoded = bodyRes.base64Encoded
            ? Buffer.from(bodyRes.body, "base64").toString("utf8")
            : bodyRes.body;
          if (!mime.includes("javascript") && decoded.length <= 768 * 1024) {
            responseBody = this.redactor.redactBodyText(decoded, mime);
          }
        }
      } catch {
        // Streaming or redirected response
      }
    }

    if (["Image", "Font", "Media"].includes(entry.resourceType)) {
      return;
    }

    let origin = "unknown";
    let pathname = "/";
    try {
      const parsed = new URL(entry.url);
      origin = parsed.origin;
      pathname = parsed.pathname;
    } catch {
      // ignore
    }

    const exchange: CapturedHttpExchange = {
      requestId,
      sliceId: this.activeSliceId || undefined,
      timestampIso: entry.timestampIso,
      startedMs: entry.startedMs,
      durationMs: Math.max(1, Date.now() - entry.startedMs),
      method: entry.method,
      url: this.redactor.redactUrl(entry.url),
      origin,
      pathname,
      resourceType: entry.resourceType,
      requestHeaders: this.redactor.redactHeaders(entry.requestHeaders, origin),
      requestBody: this.redactor.redactBodyText(
        entry.requestBody,
        entry.requestHeaders["content-type"] || entry.requestHeaders["Content-Type"] || ""
      ),
      status: entry.status ?? 200,
      statusText: entry.statusText ?? "OK",
      mimeType: entry.mimeType ?? "application/octet-stream",
      responseHeaders: this.redactor.redactHeaders(entry.responseHeaders || {}, origin),
      responseBody,
      initiatorType: entry.initiatorType,
      initiatorUrl: entry.initiatorUrl ? this.redactor.redactUrl(entry.initiatorUrl) : undefined
    };

    this.allHttpExchanges.push(exchange);
    this.emit("httpCaptured", exchange);
  }

  private recordWsFrame(
    requestId: string,
    direction: "sent" | "received",
    response: { opcode?: number; payloadData?: string }
  ): void {
    const opcode = Number(response.opcode ?? 1);
    const rawPayload = String(response.payloadData ?? "");
    const frame: CapturedWebSocketFrame = {
      requestId,
      sliceId: this.activeSliceId || undefined,
      timestampIso: new Date().toISOString(),
      url: this.wsUrls.get(requestId) || "ws://live-session/realtime",
      direction,
      opcode,
      payloadData:
        opcode === 1
          ? this.redactor.redactBodyText(rawPayload, "application/json") || ""
          : rawPayload
    };
    this.allWsFrames.push(frame);
    this.emit("wsCaptured", frame);
  }

  public async takeAllTargetsPreciseCoverage(): Promise<V8RawScriptCoverage[]> {
    const snapshots: V8RawScriptCoverage[] = [];
    const sessions: Array<{ sessionId?: string; targetType: CdpTargetSummary["type"] }> = [
      { sessionId: undefined, targetType: "page" },
      ...Array.from(this.childSessions.values()).map((c) => ({
        sessionId: c.sessionId,
        targetType: c.type
      }))
    ];

    for (const s of sessions) {
      try {
        const res = await this.cdp.send<{ result: any[] }>(
          "Profiler.takePreciseCoverage",
          {},
          s.sessionId,
          10000
        );
        for (const item of res.result || []) {
          snapshots.push({
            scriptId: `${s.sessionId || "root"}:${item.scriptId}`,
            url: String(item.url || ""),
            sessionId: s.sessionId,
            targetType: s.targetType,
            functions: item.functions || []
          });
        }
      } catch {
        // Worker or child frame may have exited
      }
    }
    return snapshots;
  }

  public async snapshotIndexedDb(): Promise<IndexedDbDatabaseSnapshot[]> {
    if (!this.activePageUrl.startsWith("http")) return [];
    let securityOrigin: string;
    try {
      securityOrigin = new URL(this.activePageUrl).origin;
    } catch {
      return [];
    }

    const results: IndexedDbDatabaseSnapshot[] = [];
    try {
      const namesRes = await this.cdp.send<{ databaseNames: string[] }>(
        "IndexedDB.requestDatabaseNames",
        { securityOrigin },
        undefined,
        6000
      );
      for (const dbName of namesRes.databaseNames || []) {
        const dbRes = await this.cdp.send<{ databaseWithObjectStores: any }>(
          "IndexedDB.requestDatabase",
          { securityOrigin, databaseName: dbName },
          undefined,
          6000
        );
        const dbMeta = dbRes.databaseWithObjectStores;
        if (!dbMeta) continue;
        const stores: IndexedDbObjectStoreSnapshot[] = [];
        for (const os of dbMeta.objectStores || []) {
          let sampleRecords: unknown[] = [];
          let recordCount = 0;
          try {
            const countRes = await this.cdp.send<{ entriesCount?: number }>(
              "IndexedDB.getMetadata",
              { securityOrigin, databaseName: dbName, objectStoreName: os.name },
              undefined,
              4000
            );
            recordCount = Number(countRes.entriesCount ?? 0);
          } catch {
            // ignore
          }
          try {
            const dataRes = await this.cdp.send<{
              objectStoreDataEntries: Array<{ value?: { value?: any; description?: string } }>;
            }>(
              "IndexedDB.requestData",
              {
                securityOrigin,
                databaseName: dbName,
                objectStoreName: os.name,
                indexName: "",
                skipCount: 0,
                pageSize: 15
              },
              undefined,
              5000
            );
            sampleRecords = (dataRes.objectStoreDataEntries || []).map((e) =>
              this.redactor.redactJsonValue(e.value?.value ?? e.value?.description ?? null)
            );
          } catch {
            // ignore
          }
          stores.push({
            name: String(os.name),
            keyPath: os.keyPath?.string ?? os.keyPath?.array ?? null,
            autoIncrement: Boolean(os.autoIncrement),
            indexes: (os.indexes || []).map((idx: any) => ({
              name: String(idx.name),
              keyPath: idx.keyPath?.string ?? idx.keyPath?.array ?? null,
              unique: Boolean(idx.unique),
              multiEntry: Boolean(idx.multiEntry)
            })),
            sampleRecords,
            recordCount
          });
        }
        results.push({
          securityOrigin,
          name: dbName,
          version: Number(dbMeta.version ?? 1),
          objectStores: stores
        });
      }
    } catch {
      // IndexedDB empty or unavailable
    }
    return results;
  }

  public async snapshotLocalStorage(): Promise<Record<string, string>> {
    try {
      const evalRes = await this.evaluateInPage<Record<string, string>>(`(() => {
        const out = {};
        try {
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k) out[k] = localStorage.getItem(k) || "";
          }
        } catch (_) {}
        return out;
      })()`);
      if (!evalRes || typeof evalRes !== "object") return {};
      const clean: Record<string, string> = {};
      for (const [k, v] of Object.entries(evalRes)) {
        if (/(token|secret|auth|jwt|session|password|key)/i.test(k)) {
          clean[k] = "<REDACTED_STORAGE_SECRET>";
        } else {
          clean[k] = this.redactor.redactBodyText(String(v), "application/json") || "";
        }
      }
      return clean;
    } catch {
      return {};
    }
  }

  public async injectRuntimeProbes(sessionId?: string): Promise<void> {
    await this.cdp
      .send(
        "Runtime.evaluate",
        { expression: UI_DESIGN_CANVAS_AND_CSSOM_PROBE_SOURCE, returnByValue: false },
        sessionId
      )
      .catch(() => undefined);
    await this.cdp
      .send(
        "Runtime.evaluate",
        { expression: DEEP_PAGE_BRIDGE_AND_EDITOR_PROBE_SOURCE, returnByValue: false },
        sessionId
      )
      .catch(() => undefined);
  }

  public async evaluateInPage<T = any>(expression: string, sessionId?: string): Promise<T | null> {
    try {
      const res = await this.cdp.send<{ result?: { value?: T } }>(
        "Runtime.evaluate",
        {
          expression,
          returnByValue: true,
          awaitPromise: true
        },
        sessionId,
        15000
      );
      return (res.result?.value as T) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Queries Embedded PageBridge (`__exactapp_bridge_req__`) on BOTH the main Studio window
   * AND any Cross-Origin Child `<iframe>` CDP sessions, merging their state diffs & canvas mutations!
   */
  public async queryPageBridge(op: "full_snapshot" | "quick_delta"): Promise<any> {
    await this.injectRuntimeProbes(undefined);
    const buildBridgeExpr = () => `new Promise((resolve) => {
      const reqId = "cdp_" + Date.now() + "_" + Math.random().toString(36).slice(2);
      const onRes = (ev) => {
        try {
          const data = typeof ev.detail === "string" ? JSON.parse(ev.detail) : ev.detail;
          if (data && data.requestId === reqId) {
            window.removeEventListener("__exactapp_bridge_res__", onRes);
            resolve(data);
          }
        } catch (e) {
          window.removeEventListener("__exactapp_bridge_res__", onRes);
          resolve({ ok: false, error: String(e) });
        }
      };
      window.addEventListener("__exactapp_bridge_res__", onRes);
      setTimeout(() => {
        window.removeEventListener("__exactapp_bridge_res__", onRes);
        resolve({ ok: false, timeout: true });
      }, 3500);
      window.dispatchEvent(new CustomEvent("__exactapp_bridge_req__", {
        detail: JSON.stringify({ requestId: reqId, op: ${JSON.stringify(op)} })
      }));
    })`;

    const rootRaw = (await this.evaluateInPage<any>(buildBridgeExpr(), undefined)) || {};
    if (rootRaw.url) this.activePageUrl = String(rootRaw.url);

    // Also query any Cross-Origin Iframe targets (e.g. Webflow cross-subdomain canvas iframe)
    const iframeTargets = Array.from(this.childSessions.values()).filter(
      (t) => t.type === "iframe" && t.sessionId
    );

    for (const ifrTarget of iframeTargets) {
      await this.injectRuntimeProbes(ifrTarget.sessionId);
      const childRaw = await this.evaluateInPage<any>(buildBridgeExpr(), ifrTarget.sessionId);
      if (!childRaw || !childRaw.ok) continue;

      // Merge child iframe stores, component tree, stateDiffs, canvasDomMutations, effects
      if (childRaw.frameworkAndStores?.stores && rootRaw.frameworkAndStores?.stores) {
        for (const [sk, sv] of Object.entries(childRaw.frameworkAndStores.stores)) {
          rootRaw.frameworkAndStores.stores[`iframe(${ifrTarget.targetId.slice(0, 8)}).${sk}`] = sv;
        }
      }
      if (Array.isArray(childRaw.stateDiffs?.changes)) {
        rootRaw.stateDiffs = rootRaw.stateDiffs || { changes: [] };
        rootRaw.stateDiffs.changes.push(
          ...childRaw.stateDiffs.changes.map((c: any) => ({
            ...c,
            storeId: `iframeCanvas.${c.storeId || "state"}`
          }))
        );
      }
      if (Array.isArray(childRaw.canvasDomMutations)) {
        rootRaw.canvasDomMutations = [
          ...(rootRaw.canvasDomMutations || []),
          ...childRaw.canvasDomMutations.map((m: any) => ({
            ...m,
            targetFrame: "iframe_canvas"
          }))
        ];
      }
      if (Array.isArray(childRaw.effects)) {
        rootRaw.effects = [
          ...(rootRaw.effects || []),
          ...childRaw.effects.map((e: any) => ({ ...e, frame: "iframe_canvas" }))
        ];
      }
    }

    return this.redactor.redactJsonValue(rootRaw);
  }

  /**
   * Captures native CDP `DOMSnapshot.captureSnapshot` layout + computed style summary!
   */
  public async captureCdpDomSnapshotSummary(): Promise<CdpDomSnapshotSummary | undefined> {
    try {
      const snap = await this.cdp.send<{
        documents?: any[];
        strings?: string[];
      }>(
        "DOMSnapshot.captureSnapshot",
        {
          computedStyles: COMPUTED_STYLE_WHITELIST,
          includeDOMRects: true,
          includePaintOrder: true
        },
        undefined,
        10000
      );

      const docs = snap.documents || [];
      const strings = snap.strings || [];
      const str = (idx: number) => (idx >= 0 && idx < strings.length ? strings[idx] : "");

      let totalNodes = 0;
      let layoutBoxesCount = 0;
      const samples: CdpDomSnapshotSummary["computedStyleSamples"] = [];

      for (const doc of docs) {
        const nodeNames: number[] = doc.nodes?.nodeName || [];
        const attrsList: number[][] = doc.nodes?.attributes || [];
        totalNodes += nodeNames.length;

        const layoutNodeIndex: number[] = doc.layout?.nodeIndex || [];
        const boundsList: number[][] = doc.layout?.bounds || [];
        const stylesList: number[][] = doc.layout?.styles || [];
        layoutBoxesCount += layoutNodeIndex.length;

        for (let i = 0; i < layoutNodeIndex.length && samples.length < 140; i++) {
          const nIdx = layoutNodeIndex[i];
          const b = boundsList[i] || [0, 0, 0, 0];
          if (b[2] < 24 || b[3] < 18) continue;
          const tag = str(nodeNames[nIdx]).toLowerCase();
          if (!tag || tag.startsWith("#")) continue;

          const rawAttrs = attrsList[nIdx] || [];
          const attrMap: Record<string, string> = {};
          for (let a = 0; a + 1 < rawAttrs.length; a += 2) {
            const ak = str(rawAttrs[a]);
            if (ak === "id" || ak === "class" || ak === "role" || ak.startsWith("data-")) {
              attrMap[ak] = str(rawAttrs[a + 1]).slice(0, 100);
            }
          }

          const sRow = stylesList[i] || [];
          const styleMap: Record<string, string> = {};
          COMPUTED_STYLE_WHITELIST.forEach((propName, sIdx) => {
            const val = str(sRow[sIdx]);
            if (val && val !== "none" && val !== "normal" && val !== "0px" && val !== "auto") {
              styleMap[propName] = val;
            }
          });

          samples.push({
            nodeName: tag,
            attributes: attrMap,
            bounds: [Math.round(b[0]), Math.round(b[1]), Math.round(b[2]), Math.round(b[3])],
            styles: styleMap
          });
        }
      }

      return {
        documentCount: docs.length,
        totalNodes,
        layoutBoxesCount,
        computedStyleSamples: samples
      };
    } catch {
      return undefined;
    }
  }

  /**
   * Captures lossless PNG screenshot of the live viewport via CDP `Page.captureScreenshot`.
   */
  public async captureViewportScreenshotBase64(): Promise<string | undefined> {
    try {
      const res = await this.cdp.send<{ data?: string }>(
        "Page.captureScreenshot",
        { format: "png", fromSurface: true },
        undefined,
        8000
      );
      return res.data && res.data.length > 64 ? res.data : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * Captures lossless 1:1 Multi-Frame DOM, Cross-Origin & Same-Origin Canvas Iframes,
   * `<canvas>` bitmaps, CSSOM + `CSS.getStyleSheetText` rules, `DOMSnapshot` geometry,
   * PNG screenshot, and WAAPI motion!
   */
  public async captureDomAndMotionView(
    pinnedPopovers: DomAndMotionViewSnapshot["pinnedPopovers"] = []
  ): Promise<DomAndMotionViewSnapshot> {
    await this.injectRuntimeProbes(undefined);

    const [pageEval, cdpStylesheets, cdpDomSnap, screenshotPngBase64] = await Promise.all([
      this.evaluateInPage<any>(`(() => {
        const out = {
          url: location.href,
          title: document.title,
          viewport: {
            width: window.innerWidth || 1280,
            height: window.innerHeight || 800,
            devicePixelRatio: window.devicePixelRatio || 1
          },
          designTokens: null,
          appShellTopology: null,
          domExactHtml: "",
          combinedCssText: "",
          standaloneHtml: "",
          iframeArtboards: [],
          canvasSurfaces: [],
          waapiAnimations: []
        };
        try {
          const ui = globalThis.__ExactApp && globalThis.__ExactApp.UiDesignAnalyzer;
          if (ui) {
            out.designTokens = ui.extractGlobalDesignTokens ? ui.extractGlobalDesignTokens() : null;
            out.appShellTopology = ui.extractAppShellTopology ? ui.extractAppShellTopology() : null;
            const snap = ui.captureViewSnapshot ? ui.captureViewSnapshot() : null;
            if (snap) {
              out.domExactHtml = snap.domExactHtml || "";
              out.combinedCssText = snap.combinedCssText || "";
              out.standaloneHtml = snap.standaloneHtml || "";
              out.iframeArtboards = snap.iframeArtboards || [];
              out.canvasSurfaces = snap.canvasSurfaces || [];
            }
          } else {
            out.domExactHtml = document.documentElement.outerHTML;
          }
        } catch (_) {
          out.domExactHtml = document.body ? document.body.outerHTML : "";
        }
        try {
          if (document.getAnimations) {
            out.waapiAnimations = document.getAnimations().slice(0, 40).map((a) => {
              const timing = a.effect && a.effect.getTiming ? a.effect.getTiming() : {};
              const kf = a.effect && a.effect.getKeyframes ? a.effect.getKeyframes() : [];
              return {
                id: a.id || "",
                playState: a.playState,
                duration: timing.duration,
                easing: timing.easing,
                keyframesCount: kf.length,
                keyframes: kf.slice(0, 8)
              };
            });
          }
        } catch (_) {}
        return out;
      })()`),
      this.refreshAllStylesheetTexts(),
      this.captureCdpDomSnapshotSummary(),
      this.captureViewportScreenshotBase64()
    ]);

    const iframeArtboards: CapturedIframeArtboardSnapshot[] = Array.isArray(pageEval?.iframeArtboards)
      ? [...pageEval.iframeArtboards]
      : [];
    const canvasSurfaces: CapturedCanvasSurfaceSnapshot[] = Array.isArray(pageEval?.canvasSurfaces)
      ? [...pageEval.canvasSurfaces]
      : [];

    // Stitch any Cross-Origin Child `<iframe>` CDP sessions (e.g. Webflow cross-subdomain Designer Canvas!)
    const oopIframeTargets = Array.from(this.childSessions.values()).filter(
      (t) => t.type === "iframe" && t.sessionId
    );

    let stitchedStandaloneHtml = String(pageEval?.standaloneHtml || "");

    for (const oop of oopIframeTargets) {
      await this.injectRuntimeProbes(oop.sessionId);
      const childData = await this.evaluateInPage<any>(
        `(() => {
          const ui = globalThis.__ExactApp && globalThis.__ExactApp.UiDesignAnalyzer;
          if (!ui) return null;
          const snap = ui.captureViewSnapshot();
          return {
            url: location.href,
            title: document.title,
            nodeCount: document.querySelectorAll("*").length,
            designTokens: ui.extractGlobalDesignTokens(),
            domExactHtml: snap.domExactHtml,
            combinedCssText: snap.combinedCssText,
            standaloneHtml: snap.standaloneHtml
          };
        })()`,
        oop.sessionId
      );

      if (childData && childData.standaloneHtml) {
        const childIframeSheets = cdpStylesheets
          .filter((s) => s.sessionId === oop.sessionId)
          .map((s) => s.cssText)
          .join("\n");

        const mergedChildCss = [childData.combinedCssText || "", childIframeSheets]
          .filter(Boolean)
          .join("\n");

        const existingPlaceholder = iframeArtboards.find(
          (f) => !f.standaloneSrcdocHtml && (f.url === oop.url || oop.url.includes(f.url) || !f.domExactHtml)
        );

        const artboardRecord: CapturedIframeArtboardSnapshot = {
          frameId: existingPlaceholder?.frameId || oop.targetId,
          sessionId: oop.sessionId,
          url: this.redactor.redactUrl(childData.url || oop.url),
          title: String(childData.title || oop.title || "Cross-Origin Canvas Artboard"),
          nameOrId: existingPlaceholder?.nameOrId || `oop-canvas-${oop.targetId.slice(0, 8)}`,
          rect: existingPlaceholder?.rect || { x: 260, y: 48, width: 960, height: 720 },
          isCanvasArtboard: true,
          domExactHtml: childData.domExactHtml,
          combinedCssText: mergedChildCss,
          standaloneSrcdocHtml: childData.standaloneHtml,
          nodeCount: Number(childData.nodeCount || 0),
          designTokens: childData.designTokens
        };

        if (existingPlaceholder) {
          Object.assign(existingPlaceholder, artboardRecord);
        } else {
          iframeArtboards.push(artboardRecord);
        }

        // Replace empty cross-origin <iframe src="..."> in root standaloneHtml with live srcdoc!
        if (stitchedStandaloneHtml && oop.url) {
          const escapedSrcdoc = childData.standaloneHtml
            .replace(/&/g, "&amp;")
            .replace(/"/g, "&quot;");
          stitchedStandaloneHtml = stitchedStandaloneHtml.replace(
            new RegExp(`(<iframe[^>]*?)src=["'][^"']*${oop.url.slice(0, 32).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[^"']*["']`, "i"),
            `$1srcdoc="${escapedSrcdoc}"`
          );
        }
      }
    }

    // Combine root page CSSOM + CDP-captured root CSSStyleSheets so external cross-origin CDN stylesheets are also included!
    const rootCdpCss = cdpStylesheets
      .filter((s) => !s.sessionId)
      .map((s) => `/* Source: ${s.sourceUrl} */\n${s.cssText}`)
      .join("\n\n");

    const combinedCssomText = [rootCdpCss, String(pageEval?.combinedCssText || "")]
      .filter(Boolean)
      .join("\n\n");

    this.lastKnownIframeCanvasCount = iframeArtboards.length;
    this.lastKnownCanvasSurfaceCount = canvasSurfaces.length;

    if (pageEval?.title) this.activePageTitle = String(pageEval.title);
    if (pageEval?.url) this.activePageUrl = String(pageEval.url);

    return {
      capturedAtIso: new Date().toISOString(),
      url: this.redactor.redactUrl(pageEval?.url || this.activePageUrl),
      title: String(pageEval?.title || this.activePageTitle),
      viewport: pageEval?.viewport || { width: 1280, height: 800, devicePixelRatio: 1 },
      screenshotPngBase64,
      standaloneHtml: stitchedStandaloneHtml || undefined,
      domExactHtml: pageEval?.domExactHtml || undefined,
      combinedCssomText: combinedCssomText || undefined,
      cdpDomSnapshotSummary: cdpDomSnap,
      designTokens: (pageEval?.designTokens as Record<string, unknown>) || undefined,
      appShellTopology: pageEval?.appShellTopology || undefined,
      iframeArtboards,
      canvasSurfaces,
      pinnedPopovers,
      waapiAnimations: Array.isArray(pageEval?.waapiAnimations) ? pageEval.waapiAnimations : []
    };
  }

  public async pinActiveTransientPopover(
    customLabel?: string
  ): Promise<DomAndMotionViewSnapshot["pinnedPopovers"][0] | null> {
    const snap = await this.evaluateInPage<any>(`(() => {
      const selectors = [
        '[role="dialog"]',
        '[role="menu"]',
        '[role="listbox"]',
        '[role="popover"]',
        '[data-radix-popper-content-wrapper]',
        '[data-floating-ui-portal]',
        '[data-state="open"]',
        'dialog[open]',
        '.popover',
        '.dropdown-menu',
        '.context-menu',
        '.modal'
      ];
      const candidates = [];
      for (const sel of selectors) {
        for (const el of document.querySelectorAll(sel)) {
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          if (rect.width > 20 && rect.height > 20 && style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity || 1) > 0.05) {
            candidates.push({ el, rect, z: parseInt(style.zIndex, 10) || 0 });
          }
        }
      }
      candidates.sort((a, b) => b.z - a.z || (b.rect.width * b.rect.height) - (a.rect.width * a.rect.height));
      const top = candidates[0];
      if (!top) return null;
      return {
        html: top.el.outerHTML,
        label: top.el.getAttribute("aria-label") || top.el.getAttribute("role") || top.el.tagName.toLowerCase(),
        rect: { x: Math.round(top.rect.x), y: Math.round(top.rect.y), width: Math.round(top.rect.width), height: Math.round(top.rect.height) }
      };
    })()`);

    if (!snap || !snap.html) return null;
    return {
      id: `popover-${Date.now()}`,
      label: customLabel || String(snap.label || "transient-overlay"),
      capturedAtIso: new Date().toISOString(),
      html: String(snap.html),
      rect: snap.rect
    };
  }

  public async discoverRoutesAndInteractiveControls(): Promise<{
    routes: string[];
    controls: Array<{
      selector: string;
      label: string;
      role: string;
      frameContext?: "main" | "iframe_canvas";
    }>;
  }> {
    const res = await this.evaluateInPage<{
      routes: string[];
      controls: Array<{
        selector: string;
        label: string;
        role: string;
        frameContext?: "main" | "iframe_canvas";
      }>;
    }>(`(() => {
      const routes = new Set([location.pathname]);
      try {
        if (window.__NEXT_DATA__ && window.__NEXT_DATA__.page) {
          routes.add(window.__NEXT_DATA__.page);
        }
        if (window.__BUILD_MANIFEST && typeof window.__BUILD_MANIFEST === "object") {
          for (const k of Object.keys(window.__BUILD_MANIFEST)) {
            if (k.startsWith("/")) routes.add(k);
          }
        }
      } catch (_) {}

      for (const a of document.querySelectorAll("a[href]")) {
        try {
          const u = new URL(a.getAttribute("href"), location.origin);
          if (u.origin === location.origin && u.pathname.startsWith("/")) {
            routes.add(u.pathname);
          }
        } catch (_) {}
      }

      const controls = [];
      const seen = new Set();

      function scanDocControls(doc, frameContext) {
        for (const el of doc.querySelectorAll('button, [role="button"], [role="tab"], [role="menuitem"], [draggable="true"], input[type="range"], input[type="number"], input[type="color"], select')) {
          const rect = el.getBoundingClientRect();
          if (rect.width < 8 || rect.height < 8) continue;
          const label = (
            el.getAttribute("aria-label") ||
            el.getAttribute("title") ||
            el.getAttribute("data-testid") ||
            el.getAttribute("placeholder") ||
            el.textContent ||
            ""
          ).trim().replace(/\\s+/g, " ").slice(0, 64);
          if (!label) continue;
          const idPart = el.id ? "#" + el.id : el.getAttribute("data-testid") ? '[data-testid="' + el.getAttribute("data-testid") + '"]' : "";
          const selector = el.tagName.toLowerCase() + idPart;
          const key = frameContext + "::" + selector + "::" + label;
          if (seen.has(key)) continue;
          seen.add(key);
          controls.push({
            selector,
            label,
            role: el.getAttribute("draggable") === "true" ? "draggable-palette-item" : (el.getAttribute("role") || el.tagName.toLowerCase()),
            frameContext
          });
          if (controls.length >= 90) break;
        }
      }

      scanDocControls(document, "main");
      for (const ifr of document.querySelectorAll("iframe")) {
        try {
          if (ifr.contentDocument) scanDocControls(ifr.contentDocument, "iframe_canvas");
        } catch (_) {}
      }

      return { routes: Array.from(routes), controls };
    })()`);

    return res || { routes: [], controls: [] };
  }

  public async disconnect(): Promise<void> {
    await this.cdp.close();
    this.childSessions.clear();
    if (this.browserProcess && !this.browserProcess.killed) {
      try {
        this.browserProcess.kill();
      } catch {
        // ignore
      }
    }
    this.browserProcess = null;
  }
}
