import path from "node:path";
import { EventEmitter } from "node:events";
import { BrowserSessionManager } from "./cdp/BrowserSessionManager";
import { DifferentialSliceRecorder } from "./recorder/DifferentialSliceRecorder";
import { VendorFingerprinter } from "./compiler/VendorFingerprinter";
import { CloneZipCompiler } from "./exporter/CloneZipCompiler";
import { detectToolchain, type ToolchainStatus } from "./utils/ToolchainDetector";
import type {
  BrowserChoice,
  CompileProgressEvent,
  CompileResultSummary,
  CoverageGapReport,
  DetectedPackageInfo,
  SessionPhase,
  StudioLiveState
} from "../shared/types";

export class StudioController extends EventEmitter {
  public readonly session: BrowserSessionManager;
  public readonly recorder: DifferentialSliceRecorder;
  private readonly fingerprinter = new VendorFingerprinter();
  private toolchain: ToolchainStatus;

  private phase: SessionPhase = "disconnected";
  private browserChoice: BrowserChoice = "chrome";
  private debugPort = 9222;
  private targetUrl = "https://";
  private cachedPackages: DetectedPackageInfo[] = [];
  private cachedGaps: CoverageGapReport = {
    discoveredRoutes: [],
    visitedRoutes: [],
    unvisitedRoutes: [],
    interactiveControls: []
  };
  private lastCompileResult: CompileResultSummary | null = null;
  private lastError: string | null = null;

  constructor(private readonly projectRoot: string, private readonly userDataDir: string) {
    super();
    this.toolchain = detectToolchain(projectRoot);
    this.session = new BrowserSessionManager(projectRoot, userDataDir);
    this.recorder = new DifferentialSliceRecorder(this.session);

    const notify = () => this.emit("state", this.getState());
    this.session.on("stateChanged", notify);
    this.session.on("scriptCaptured", () => {
      this.cachedPackages = this.fingerprinter.detectPackages(this.session.getCapturedScripts());
      notify();
    });
    this.session.on("wasmCaptured", notify);
    this.session.on("httpCaptured", notify);
    this.session.on("wsCaptured", notify);
    this.session.cdp.on("disconnected", () => {
      if (this.phase === "inspector_attached" || this.phase === "recording_slice") {
        this.phase = "clean_browser_open";
        notify();
      }
    });
  }

  public refreshToolchain(): ToolchainStatus {
    this.toolchain = detectToolchain(this.projectRoot);
    this.emit("state", this.getState());
    return this.toolchain;
  }

  public getState(): StudioLiveState {
    const pageInfo = this.session.getActivePageInfo();
    const scripts = this.session.getCapturedScripts();
    const stylesheets = this.session.getCapturedStylesheets();
    const canvasCounts = this.session.getLiveCanvasCounts();
    const activeSlice = this.recorder.getActiveSliceInfo();

    return {
      phase: this.phase,
      browser: this.browserChoice,
      debugPort: this.debugPort,
      targetUrl: this.targetUrl,
      activePageTitle: pageInfo.title,
      activePageUrl: pageInfo.url,
      attachedTargets: this.phase === "disconnected" ? [] : this.session.getAttachedTargets(),
      scriptCount: scripts.length,
      stylesheetCount: stylesheets.length,
      iframeCanvasCount: canvasCounts.iframeCanvasCount,
      canvasSurfaceCount: canvasCounts.canvasSurfaceCount,
      wasmCount: this.session.getCapturedWasmAssets().length,
      sourceMapRecoveredCount: scripts.filter((s) => Boolean(s.rawSourceMapJson)).length,
      totalHttpCaptured: this.session.allHttpExchanges.length,
      totalWsFramesCaptured: this.session.allWsFrames.length,
      activeSliceId: activeSlice?.id ?? null,
      activeSliceName: activeSlice?.name ?? null,
      activeSliceStartedAt: activeSlice?.startedAtMs ?? null,
      slices: this.recorder.completedSlices.map((s) => ({
        id: s.id,
        index: s.index,
        name: s.name,
        slug: s.slug,
        durationMs: s.durationMs,
        coveredFunctionsCount: s.coverageDeltas.length,
        stateDiffCount: s.stateDiffs.length,
        canvasMutationCount: s.canvasDomMutations.length,
        httpCount: s.httpExchanges.length,
        wsCount: s.wsFrames.length,
        pinnedPopoversCount: s.viewAfter?.pinnedPopovers.length ?? 0,
        hasScreenshot: Boolean(s.viewAfter?.screenshotPngBase64)
      })),
      detectedPackages: this.cachedPackages,
      coverageGaps: this.cachedGaps,
      toolchain: {
        chromeAvailable: Boolean(this.toolchain.chromePath),
        edgeAvailable: Boolean(this.toolchain.edgePath),
        wabtAvailable: Boolean(this.toolchain.wasm2watPath),
        wabtBinDir: this.toolchain.wabtBinDir,
        wasmEngineLabel: this.toolchain.wasmEngineLabel
      },
      lastCompileResult: this.lastCompileResult,
      lastError: this.lastError
    };
  }

  public async launchCleanBrowser(params: {
    browser: BrowserChoice;
    port: number;
    targetUrl: string;
    headless?: boolean;
    executablePathOverride?: string;
  }): Promise<StudioLiveState> {
    this.lastError = null;
    this.browserChoice = params.browser;
    this.debugPort = params.port;
    this.targetUrl = params.targetUrl;
    this.toolchain = detectToolchain(this.projectRoot);

    const exe =
      params.executablePathOverride ||
      (params.browser === "edge"
        ? this.toolchain.edgePath || this.toolchain.chromePath
        : this.toolchain.chromePath || this.toolchain.edgePath);

    if (!exe) {
      this.lastError =
        "Neither Google Chrome nor Microsoft Edge was found. Install Chrome/Edge or set CHROME_PATH.";
      this.emit("state", this.getState());
      throw new Error(this.lastError);
    }

    try {
      await this.session.launchCleanBrowser({
        browser: params.browser,
        executablePath: exe,
        port: params.port,
        targetUrl: params.targetUrl,
        headless: params.headless
      });
      this.phase = "clean_browser_open";
      const st = this.getState();
      this.emit("state", st);
      return st;
    } catch (err: any) {
      this.lastError = String(err?.message || err);
      this.emit("state", this.getState());
      throw err;
    }
  }

  public async attachInspector(preferredUrl?: string, debugPortOverride?: number): Promise<StudioLiveState> {
    this.lastError = null;
    if (typeof debugPortOverride === "number" && debugPortOverride > 0) {
      this.debugPort = debugPortOverride;
      (this.session as any).debugPort = debugPortOverride;
    }
    try {
      await this.session.attachInspector(preferredUrl);
      this.phase = "inspector_attached";
      this.cachedPackages = this.fingerprinter.detectPackages(this.session.getCapturedScripts());
      this.cachedGaps = await this.recorder.refreshCoverageGaps();
      const st = this.getState();
      this.emit("state", st);
      return st;
    } catch (err: any) {
      this.lastError = String(err?.message || err);
      this.emit("state", this.getState());
      throw err;
    }
  }

  public async softReloadBootCapture(): Promise<StudioLiveState> {
    this.lastError = null;
    try {
      await this.session.softReloadAndCaptureBoot();
      this.cachedPackages = this.fingerprinter.detectPackages(this.session.getCapturedScripts());
      this.cachedGaps = await this.recorder.refreshCoverageGaps();
      const st = this.getState();
      this.emit("state", st);
      return st;
    } catch (err: any) {
      this.lastError = String(err?.message || err);
      this.emit("state", this.getState());
      throw err;
    }
  }

  public async startFeatureSlice(name: string): Promise<StudioLiveState> {
    this.lastError = null;
    if (this.phase !== "inspector_attached" && this.phase !== "recording_slice") {
      throw new Error("Attach Inspector Mode first before starting a Feature Slice.");
    }
    await this.recorder.startSlice(name);
    this.phase = "recording_slice";
    const st = this.getState();
    this.emit("state", st);
    return st;
  }

  public async pinActivePopover(
    label?: string
  ): Promise<{ pinned: boolean; state: StudioLiveState }> {
    const pinned = await this.recorder.pinTransientPopoverInActiveSlice(label);
    const st = this.getState();
    this.emit("state", st);
    return { pinned, state: st };
  }

  public async stopFeatureSlice(): Promise<StudioLiveState> {
    this.lastError = null;
    await this.recorder.stopSlice();
    this.phase = "inspector_attached";
    this.cachedGaps = await this.recorder.refreshCoverageGaps();
    const st = this.getState();
    this.emit("state", st);
    return st;
  }

  public deleteSlice(sliceId: string): StudioLiveState {
    this.recorder.deleteSlice(sliceId);
    const st = this.getState();
    this.emit("state", st);
    return st;
  }

  public async refreshCoverageGaps(): Promise<StudioLiveState> {
    if (this.session.cdp.isConnected()) {
      this.cachedGaps = await this.recorder.refreshCoverageGaps();
    }
    const st = this.getState();
    this.emit("state", st);
    return st;
  }

  public async compileCloneZip(outputZipPath?: string): Promise<CompileResultSummary> {
    this.lastError = null;
    if (this.recorder.isRecording()) {
      await this.recorder.stopSlice();
    }
    const prevPhase = this.phase;
    this.phase = "compiling";
    this.emit("state", this.getState());

    this.toolchain = detectToolchain(this.projectRoot);
    const compiler = new CloneZipCompiler(this.session, this.recorder, this.toolchain);

    const outZip =
      outputZipPath || path.join(this.projectRoot, "exports", `clone-${Date.now()}.zip`);

    try {
      const summary = await compiler.compileCloneZip({
        outputZipPath: outZip,
        onProgress: (ev: CompileProgressEvent) => {
          this.emit("compileProgress", ev);
        }
      });
      this.lastCompileResult = summary;
      this.phase = this.session.cdp.isConnected() ? "inspector_attached" : prevPhase;
      this.emit("state", this.getState());
      return summary;
    } catch (err: any) {
      this.lastError = String(err?.message || err);
      this.phase = this.session.cdp.isConnected() ? "inspector_attached" : prevPhase;
      this.emit("state", this.getState());
      throw err;
    }
  }

  public async shutdown(): Promise<void> {
    await this.session.disconnect();
    this.phase = "disconnected";
  }
}
