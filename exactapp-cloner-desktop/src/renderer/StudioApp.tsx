import React, { useEffect, useState } from "react";
import type {
  BrowserChoice,
  CompileProgressEvent,
  StudioLiveState
} from "../shared/types";

export function StudioApp() {
  const [state, setState] = useState<StudioLiveState | null>(null);
  const [browser, setBrowser] = useState<BrowserChoice>("chrome");
  const [port, setPort] = useState<number>(9222);
  const [targetUrl, setTargetUrl] = useState<string>("https://");
  const [sliceName, setSliceName] = useState<string>("");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [progress, setProgress] = useState<CompileProgressEvent | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    void window.exactAppStudio.getState().then((st) => {
      setState(st);
      setBrowser(st.browser);
      setPort(st.debugPort);
      if (st.targetUrl && st.targetUrl !== "https://") {
        setTargetUrl(st.targetUrl);
      }
    });
    const unsubState = window.exactAppStudio.onStateChange(setState);
    const unsubProg = window.exactAppStudio.onCompileProgress(setProgress);
    return () => {
      unsubState();
      unsubProg();
    };
  }, []);

  const flashToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3600);
  };

  const handleLaunchClean = async () => {
    setBusyAction("launch");
    try {
      await window.exactAppStudio.launchCleanBrowser({
        browser,
        port,
        targetUrl: targetUrl.trim() || "about:blank"
      });
      flashToast(
        "Clean browser launched with zero hooks. Sign in and open your editor, then click 2. Attach Inspector."
      );
    } catch (err: any) {
      flashToast(String(err?.message || err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleAttachInspector = async () => {
    setBusyAction("attach");
    try {
      const preferred =
        targetUrl.trim() && targetUrl.trim() !== "https://" ? targetUrl.trim() : undefined;
      await window.exactAppStudio.attachInspector(preferred, port);
      flashToast(
        "Inspector attached across Main Studio + Child Canvas Iframes + CSSOM + Web Workers!"
      );
    } catch (err: any) {
      flashToast(String(err?.message || err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleSoftReloadBoot = async () => {
    setBusyAction("reloadBoot");
    try {
      await window.exactAppStudio.softReloadBoot();
      flashToast(
        "Soft-Reload complete: captured full bootstrap APIs, WebSockets, WASM, and Canvas Iframes while keeping login!"
      );
    } catch (err: any) {
      flashToast(String(err?.message || err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartSlice = async () => {
    setBusyAction("startSlice");
    try {
      const nextIdx = (state?.slices.length ?? 0) + 1;
      await window.exactAppStudio.startSlice(sliceName.trim() || `Feature Slice ${nextIdx}`);
    } catch (err: any) {
      flashToast(String(err?.message || err));
    } finally {
      setBusyAction(null);
    }
  };

  const handleStopSlice = async () => {
    setBusyAction("stopSlice");
    try {
      await window.exactAppStudio.stopSlice();
      setSliceName("");
      flashToast(
        "Feature Slice captured: V8 AST closures + Canvas Iframe mutations + Store diffs + Screenshot saved!"
      );
    } catch (err: any) {
      flashToast(String(err?.message || err));
    } finally {
      setBusyAction(null);
    }
  };

  const handlePinPopover = async () => {
    const res = await window.exactAppStudio.pinPopover();
    flashToast(
      res.pinned
        ? "Pinned open transient modal/popover into current slice!"
        : "No visible transient dialog/menu detected on page."
    );
  };

  const handleCompileZip = async () => {
    setBusyAction("compile");
    setProgress({
      stage: "Starting",
      percent: 2,
      detail: "Preparing multi-frame visual editor & full-stack compiler..."
    });
    try {
      const summary = await window.exactAppStudio.compileCloneZip();
      if (summary) {
        flashToast(`Compiled clone.zip (${(summary.byteSize / 1024).toFixed(1)} KB)!`);
      }
    } catch (err: any) {
      flashToast(`Compile failed: ${String(err?.message || err)}`);
    } finally {
      setBusyAction(null);
      setTimeout(() => setProgress(null), 2500);
    }
  };

  const isAttached =
    state?.phase === "inspector_attached" ||
    state?.phase === "recording_slice" ||
    state?.phase === "compiling";
  const isRecording = state?.phase === "recording_slice";

  return (
    <div className="h-screen w-screen flex flex-col bg-[#090b10] text-slate-100 overflow-hidden">
      {/* Top Header — Clean, Zero Top-Screen Overlay Intrusion, Zero Missing REA Warning */}
      <header className="px-6 py-3.5 bg-[#0d1117] border-b border-slate-800/90 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3">
          <div className="h-8 w-8 rounded-lg bg-indigo-600/20 border border-indigo-500/40 flex items-center justify-center text-indigo-300 font-bold text-sm">
            EA
          </div>
          <div>
            <h1 className="text-sm font-bold tracking-tight text-white flex items-center gap-2">
              ExactApp Cloner Desktop
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 font-medium">
                v4.0 Multi-Frame Canvas &amp; Editor Engine
              </span>
            </h1>
            <p className="text-xs text-slate-400">
              Iframe Artboard &amp; CSSOM Capturer • React Fiber &amp; Store Introspector • Webpack-5
              32MB AST Slicer • Pure-TS WASM Inspector
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 text-[11px]">
          <StatusBadge
            ok={Boolean(state?.toolchain.chromeAvailable || state?.toolchain.edgeAvailable)}
            label={
              state?.toolchain.chromeAvailable
                ? "Chrome Ready"
                : state?.toolchain.edgeAvailable
                ? "Edge Ready"
                : "Attach via CDP Port"
            }
          />
          <StatusBadge ok={true} label="Embedded Fiber + CSSOM Probes Ready" />
          <StatusBadge
            ok={true}
            label={state?.toolchain.wasmEngineLabel || "Built-in WASM Inspector Ready"}
          />
        </div>
      </header>

      {(toast || state?.lastError) && (
        <div className="px-6 py-2 bg-indigo-950/70 border-b border-indigo-500/30 text-xs text-indigo-200 flex items-center justify-between">
          <span>{toast || state?.lastError}</span>
        </div>
      )}

      {/* Main 3-Column Studio Grid */}
      <main className="flex-1 grid grid-cols-12 gap-4 p-5 overflow-hidden">
        {/* LEFT COLUMN: Browser Session + Multi-Frame Telemetry */}
        <section className="col-span-4 flex flex-col gap-4 overflow-y-auto pr-1">
          <div className="rounded-xl bg-[#0e131d] border border-slate-800 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                1. Clean Browser &amp; Inspector Attach
              </h2>
              <span className="text-[11px] text-slate-400">Zero Hooks During Login</span>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Browser Engine</label>
                <select
                  value={browser}
                  onChange={(e) => setBrowser(e.target.value as BrowserChoice)}
                  className="w-full bg-[#161d2b] border border-slate-700 rounded-md px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                >
                  <option value="chrome">Google Chrome</option>
                  <option value="edge">Microsoft Edge</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Local CDP Port</label>
                <input
                  type="number"
                  value={port}
                  onChange={(e) => setPort(Number(e.target.value) || 9222)}
                  className="w-full bg-[#161d2b] border border-slate-700 rounded-md px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                />
              </div>
            </div>

            <div>
              <label className="block text-[11px] text-slate-400 mb-1">
                Target Web App / Editor URL
              </label>
              <input
                type="text"
                value={targetUrl}
                onChange={(e) => setTargetUrl(e.target.value)}
                placeholder="https://webflow.com/design/... or https://app.example.com"
                className="w-full bg-[#161d2b] border border-slate-700 rounded-md px-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                onClick={() => void handleLaunchClean()}
                disabled={busyAction !== null}
                className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-white transition disabled:opacity-50 cursor-pointer"
              >
                {busyAction === "launch" ? "Launching..." : "1. Launch Clean"}
              </button>
              <button
                onClick={() => void handleAttachInspector()}
                disabled={busyAction !== null}
                className="px-3 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-semibold text-white transition disabled:opacity-50 cursor-pointer"
              >
                {busyAction === "attach"
                  ? "Attaching..."
                  : isAttached
                  ? "Re-Attach CDP"
                  : "2. Attach Inspector"}
              </button>
            </div>

            {isAttached && (
              <button
                onClick={() => void handleSoftReloadBoot()}
                disabled={busyAction !== null}
                className="w-full px-3 py-2 rounded-lg bg-cyan-950/60 hover:bg-cyan-900/60 border border-cyan-500/35 text-xs font-medium text-cyan-200 transition disabled:opacity-50 cursor-pointer"
              >
                {busyAction === "reloadBoot"
                  ? "Capturing Boot Lifecycle..."
                  : "Soft-Reload & Capture Full Boot APIs / Canvas Init (Keep Login)"}
              </button>
            )}
          </div>

          {/* Live Multi-Frame CDP Targets & Telemetry Card */}
          <div className="rounded-xl bg-[#0e131d] border border-slate-800 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                Live Multi-Frame &amp; Canvas Telemetry
              </h2>
              <span
                className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${
                  isAttached
                    ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                    : "bg-slate-800 text-slate-400"
                }`}
              >
                {state?.phase || "disconnected"}
              </span>
            </div>

            {state?.activePageUrl && (
              <div className="p-2.5 rounded-lg bg-[#141b29] border border-slate-800 text-xs truncate">
                <div className="font-semibold text-slate-200 truncate">
                  {state.activePageTitle || "Active Workspace Tab"}
                </div>
                <div className="text-[11px] text-slate-400 truncate">{state.activePageUrl}</div>
              </div>
            )}

            <div className="grid grid-cols-3 gap-2 text-center">
              <MetricBox label="JS Chunks" value={state?.scriptCount ?? 0} />
              <MetricBox label="CSSOM Sheets" value={state?.stylesheetCount ?? 0} />
              <MetricBox label="Canvas Iframes" value={state?.iframeCanvasCount ?? 0} />
              <MetricBox label="2D/GL Canvases" value={state?.canvasSurfaceCount ?? 0} />
              <MetricBox label="WASM Bins" value={state?.wasmCount ?? 0} />
              <MetricBox label="SourceMaps" value={state?.sourceMapRecoveredCount ?? 0} />
              <MetricBox label="HTTP Calls" value={state?.totalHttpCaptured ?? 0} />
              <MetricBox label="WS Frames" value={state?.totalWsFramesCaptured ?? 0} />
              <MetricBox label="CDP Targets" value={state?.attachedTargets.length ?? 0} />
            </div>

            {state && state.attachedTargets.length > 0 && (
              <div className="space-y-1 max-h-28 overflow-y-auto pt-1">
                <div className="text-[11px] text-slate-400 font-medium">
                  Attached Studio, Canvas Iframe &amp; Worker Targets:
                </div>
                {state.attachedTargets.map((t) => (
                  <div
                    key={t.targetId}
                    className="flex items-center gap-2 text-[11px] px-2 py-1 rounded bg-[#141a26] text-slate-300"
                  >
                    <span className="px-1.5 py-0.5 rounded bg-indigo-500/20 text-indigo-300 uppercase font-semibold text-[10px]">
                      {t.type}
                    </span>
                    <span className="truncate">{t.url || t.title || t.targetId}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Detected Open-Source Packages */}
          <div className="rounded-xl bg-[#0e131d] border border-slate-800 p-4 space-y-2 flex-1 min-h-32">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                Fingerprinted NPM Stack ({state?.detectedPackages.length ?? 0})
              </h2>
              <span className="text-[11px] text-slate-500">Sub-module filtered</span>
            </div>
            {state && state.detectedPackages.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {state.detectedPackages.map((pkg) => (
                  <span
                    key={pkg.name}
                    title={pkg.evidence.join("\n")}
                    className="px-2 py-1 rounded-md bg-[#161f30] border border-slate-700/80 text-[11px] text-cyan-300 font-mono"
                  >
                    {pkg.name}
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-500 pt-1">
                Attach Inspector to fingerprint React, Zustand, Redux, GrapesJS, Craft.js, React
                Flow, Tiptap, Monaco, Konva, Three.js, Yjs, Radix, and 40+ libraries.
              </p>
            )}
          </div>
        </section>

        {/* CENTER COLUMN: Differential Feature Slice Recorder & Timeline */}
        <section className="col-span-5 flex flex-col gap-4 overflow-hidden">
          <div className="rounded-xl bg-[#0e131d] border border-slate-800 p-4 space-y-3 shrink-0">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                2. Differential Feature &amp; Canvas Slice Recorder
              </h2>
              <span className="text-[11px] text-slate-400">
                V8 AST + Canvas Iframe Δ + Fiber Store Δ + PNG
              </span>
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                disabled={isRecording}
                value={isRecording ? state?.activeSliceName || sliceName : sliceName}
                onChange={(e) => setSliceName(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.nativeEvent.isComposing &&
                    e.keyCode !== 229 &&
                    !isRecording &&
                    isAttached
                  ) {
                    void handleStartSlice();
                  }
                }}
                placeholder="Name action (e.g. Drag Section onto Canvas, Edit Padding in Style Panel)..."
                className="flex-1 bg-[#161d2b] border border-slate-700 rounded-lg px-3 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-indigo-500 disabled:opacity-60"
              />
              {!isRecording ? (
                <button
                  onClick={() => void handleStartSlice()}
                  disabled={!isAttached || busyAction !== null}
                  className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-40 text-xs font-bold text-white transition cursor-pointer shrink-0"
                >
                  Start Slice
                </button>
              ) : (
                <button
                  onClick={() => void handleStopSlice()}
                  disabled={busyAction !== null}
                  className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-bold text-white transition cursor-pointer shrink-0"
                >
                  Stop Slice
                </button>
              )}
            </div>

            {isRecording && (
              <div className="p-2.5 rounded-lg bg-rose-950/40 border border-rose-500/40 flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs text-rose-200">
                  <span className="h-2 w-2 rounded-full bg-rose-500 animate-ping" />
                  <span>
                    Perform the editor/canvas action in Chrome now. Opened a dropdown/modal? Click{" "}
                    <strong>Pin Open Popover</strong> before closing it.
                  </span>
                </div>
                <button
                  onClick={() => void handlePinPopover()}
                  className="px-2.5 py-1 rounded bg-amber-500/20 border border-amber-400/40 hover:bg-amber-500/30 text-xs font-semibold text-amber-200 shrink-0 ml-2 cursor-pointer"
                >
                  Pin Open Popover
                </button>
              </div>
            )}
          </div>

          <div className="rounded-xl bg-[#0e131d] border border-slate-800 p-4 flex-1 flex flex-col overflow-hidden">
            <div className="flex items-center justify-between mb-3 shrink-0">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                Recorded Feature Slices ({state?.slices.length ?? 0})
              </h2>
            </div>

            <div className="flex-1 overflow-y-auto space-y-2.5 pr-1">
              {state && state.slices.length > 0 ? (
                state.slices.map((sl) => (
                  <div
                    key={sl.id}
                    className="p-3 rounded-lg bg-[#141b29] border border-slate-800 hover:border-slate-700 transition space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 font-mono text-[11px] font-bold">
                          #{sl.index}
                        </span>
                        <span className="text-xs font-semibold text-white truncate">{sl.name}</span>
                      </div>
                      <button
                        onClick={() => void window.exactAppStudio.deleteSlice(sl.id)}
                        className="text-slate-500 hover:text-rose-400 text-xs px-1.5 cursor-pointer"
                        title="Remove slice"
                      >
                        Remove
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-2 text-[11px] text-slate-300">
                      <span className="px-2 py-0.5 rounded bg-slate-800">
                        <strong>{sl.coveredFunctionsCount}</strong> V8 Fns
                      </span>
                      <span className="px-2 py-0.5 rounded bg-cyan-950/60 text-cyan-200 border border-cyan-500/20">
                        <strong>{sl.canvasMutationCount}</strong> Canvas Δ
                      </span>
                      <span className="px-2 py-0.5 rounded bg-slate-800">
                        <strong>{sl.stateDiffCount}</strong> Store Δ
                      </span>
                      <span className="px-2 py-0.5 rounded bg-slate-800">
                        <strong>{sl.httpCount}</strong> HTTP / <strong>{sl.wsCount}</strong> WS
                      </span>
                      {sl.pinnedPopoversCount > 0 && (
                        <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300">
                          {sl.pinnedPopoversCount} Popover
                        </span>
                      )}
                      {sl.hasScreenshot && (
                        <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                          PNG Captured
                        </span>
                      )}
                    </div>
                  </div>
                ))
              ) : (
                <div className="h-full flex flex-col items-center justify-center text-center px-6 text-slate-500 text-xs space-y-2">
                  <p className="font-medium text-slate-400">
                    Ready to Record Visual Editor &amp; Canvas Workflows
                  </p>
                  <p>
                    Even with zero manual slices, clicking <strong>Compile clone.zip</strong>{" "}
                    captures 100% of live Studio Panels, Child Canvas Iframes, CSSOM rules, PNG
                    Screenshots, Fiber Stores, and Client Editor Blueprints. Recording 3–5 slices
                    (Add Element, Edit Style, Switch Breakpoint, Undo/Export) isolates exact per-tool
                    V8 AST closures!
                  </p>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* RIGHT COLUMN: Coverage Gap Detector + Compile clone.zip */}
        <section className="col-span-3 flex flex-col gap-4 overflow-hidden">
          <div className="rounded-xl bg-[#0e131d] border border-slate-800 p-4 flex-1 flex flex-col overflow-hidden">
            <div className="flex items-center justify-between mb-2 shrink-0">
              <h2 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                Editor &amp; Route Coverage
              </h2>
              <button
                onClick={() => void window.exactAppStudio.refreshGaps()}
                disabled={!isAttached}
                className="text-[11px] text-indigo-400 hover:text-indigo-300 disabled:opacity-40 cursor-pointer"
              >
                Scan Workspace
              </button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-3 text-xs pr-1">
              <div>
                <div className="text-[11px] font-semibold text-slate-400 mb-1">
                  Unvisited Routes ({state?.coverageGaps.unvisitedRoutes.length ?? 0})
                </div>
                {state && state.coverageGaps.unvisitedRoutes.length > 0 ? (
                  <div className="space-y-1">
                    {state.coverageGaps.unvisitedRoutes.slice(0, 10).map((r) => (
                      <div
                        key={r}
                        className="px-2 py-1 rounded bg-amber-950/30 border border-amber-500/20 text-amber-200 font-mono text-[11px] truncate"
                      >
                        {r}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[11px] text-slate-500">
                    {isAttached
                      ? "All discovered routes visited!"
                      : "Attach Inspector to scan Studio & Canvas controls."}
                  </div>
                )}
              </div>

              <div>
                <div className="text-[11px] font-semibold text-slate-400 mb-1">
                  Discovered Studio &amp; Canvas Controls (
                  {state?.coverageGaps.interactiveControls.length ?? 0})
                </div>
                <div className="space-y-1">
                  {(state?.coverageGaps.interactiveControls || []).slice(0, 22).map((c, idx) => (
                    <div
                      key={`${c.selector}-${idx}`}
                      className="flex items-center justify-between px-2 py-1 rounded bg-[#141b29] text-[11px]"
                    >
                      <span className="truncate text-slate-300">{c.label}</span>
                      <span
                        className={`ml-2 shrink-0 text-[10px] px-1.5 rounded ${
                          c.recorded
                            ? "bg-emerald-500/20 text-emerald-300"
                            : c.frameContext === "iframe_canvas"
                            ? "bg-cyan-500/20 text-cyan-300"
                            : "bg-slate-800 text-slate-400"
                        }`}
                      >
                        {c.recorded
                          ? "Recorded"
                          : c.frameContext === "iframe_canvas"
                          ? "canvas"
                          : c.role}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* Phase 3: Deterministic clone.zip Compiler */}
          <div className="rounded-xl bg-gradient-to-b from-[#131a2e] to-[#0e131d] border border-indigo-500/40 p-4 space-y-3 shrink-0">
            <h2 className="text-xs font-bold uppercase tracking-wider text-indigo-300">
              3. Compile AI-Agent Bundle
            </h2>
            <p className="text-[11px] text-slate-300 leading-relaxed">
              Packages 1:1 Multi-Frame DOM, Child Canvas Iframes, CSSOM Stylesheets, PNG
              Screenshots, Client Visual Editor Blueprint, 3-Hop V8 AST Slices, WASM Contracts,
              OpenAPI/Prisma Specs, and Secret Scrubber into{" "}
              <code className="text-indigo-300">clone.zip</code>.
            </p>

            {progress && (
              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-indigo-200">
                  <span>{progress.stage}</span>
                  <span>{progress.percent}%</span>
                </div>
                <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-indigo-500 transition-all duration-300"
                    style={{ width: `${progress.percent}%` }}
                  />
                </div>
                <div className="text-[10px] text-slate-400 truncate">{progress.detail}</div>
              </div>
            )}

            <button
              onClick={() => void handleCompileZip()}
              disabled={!isAttached || busyAction === "compile"}
              className="w-full py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-xs font-bold text-white shadow-lg shadow-indigo-950/50 transition cursor-pointer"
            >
              {busyAction === "compile"
                ? "Compiling clone.zip..."
                : "Compile Deterministic clone.zip"}
            </button>

            {state?.lastCompileResult && (
              <div className="p-2.5 rounded-lg bg-emerald-950/35 border border-emerald-500/30 text-[11px] text-emerald-200 space-y-1.5">
                <div className="font-semibold">
                  Exported {(state.lastCompileResult.byteSize / 1024).toFixed(1)} KB (
                  {state.lastCompileResult.secretsRedactedCount} secrets scrubbed)
                </div>
                <div className="text-[10px] text-emerald-300/80">
                  {state.lastCompileResult.iframeArtboardsCompiled} canvas iframes •{" "}
                  {state.lastCompileResult.stylesheetsCaptured} CSSOM sheets •{" "}
                  {state.lastCompileResult.screenshotsCaptured} PNGs •{" "}
                  {state.lastCompileResult.featureSlicesCompiled} slices •{" "}
                  {state.lastCompileResult.restEndpointsCount} REST
                </div>
                <button
                  onClick={() =>
                    void window.exactAppStudio.revealInExplorer(
                      state.lastCompileResult!.zipFilePath
                    )
                  }
                  className="underline text-emerald-300 hover:text-white text-[11px] cursor-pointer"
                >
                  Show clone.zip in Explorer
                </button>
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}

function StatusBadge({ ok, label }: { ok: boolean; label: string }) {
  return (
    <span
      className={`px-2.5 py-1 rounded-full border font-medium flex items-center gap-1.5 ${
        ok
          ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
          : "bg-amber-500/10 border-amber-500/30 text-amber-300"
      }`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${ok ? "bg-emerald-400" : "bg-amber-400"}`} />
      {label}
    </span>
  );
}

function MetricBox({ label, value }: { label: string; value: number }) {
  return (
    <div className="p-2 rounded-lg bg-[#141b29] border border-slate-800/90">
      <div className="text-sm font-bold text-white font-mono">{value}</div>
      <div className="text-[10px] text-slate-400">{label}</div>
    </div>
  );
}
