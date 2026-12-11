import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import AdmZip from "adm-zip";
import type { BrowserSessionManager } from "../cdp/BrowserSessionManager";
import type { DifferentialSliceRecorder } from "../recorder/DifferentialSliceRecorder";
import type { ToolchainStatus } from "../utils/ToolchainDetector";
import type {
  CompileProgressEvent,
  CompileResultSummary,
  FeatureSliceRecord
} from "../../shared/types";
import { VendorFingerprinter } from "../compiler/VendorFingerprinter";
import { BundleUnpackerAndAstSlicer } from "../compiler/BundleUnpackerAndAstSlicer";
import { WasmDecompilerBridge } from "../compiler/WasmDecompilerBridge";
import {
  ClientEditorBlueprintSynthesizer,
  type VisualEditorCanvasBlueprint
} from "../compiler/ClientEditorBlueprintSynthesizer";
import { ProtocolSynthesizerV3 } from "../backend-synth/ProtocolSynthesizerV3";
import { DatabaseAndLogicInferencer } from "../backend-synth/DatabaseAndLogicInferencer";
import { VerificationHarnessBuilder } from "../backend-synth/VerificationHarnessBuilder";
import { SecretRedactor } from "../security/SecretRedactor";

export class CloneZipCompiler {
  private readonly fingerprinter = new VendorFingerprinter();
  private readonly unpacker = new BundleUnpackerAndAstSlicer();
  private readonly editorSynth = new ClientEditorBlueprintSynthesizer();
  private readonly protoSynth = new ProtocolSynthesizerV3();
  private readonly dbInferencer = new DatabaseAndLogicInferencer();
  private readonly verifierBuilder = new VerificationHarnessBuilder();

  constructor(
    private readonly session: BrowserSessionManager,
    private readonly recorder: DifferentialSliceRecorder,
    private readonly toolchain: ToolchainStatus
  ) {}

  public async compileCloneZip(options: {
    outputZipPath: string;
    onProgress?: (ev: CompileProgressEvent) => void;
  }): Promise<CompileResultSummary> {
    const emit = (stage: string, percent: number, detail: string) => {
      options.onProgress?.({ stage, percent, detail });
    };

    emit(
      "Snapshot Multi-Frame Workspace",
      8,
      "Capturing main DOM, child Canvas Iframes, CSSOM rules, screenshots, Fiber stores, and IndexedDB..."
    );

    const pageInfo = this.session.getActivePageInfo();
    const [fullBridgeSnapshot, baselineView, indexedDbs, coverageGaps, stylesheets] =
      await Promise.all([
        this.session.queryPageBridge("full_snapshot"),
        this.session.captureDomAndMotionView([]),
        this.session.snapshotIndexedDb(),
        this.recorder.refreshCoverageGaps(),
        this.session.refreshAllStylesheetTexts()
      ]);

    const scripts = this.session.getCapturedScripts();
    const wasmAssets = this.session.getCapturedWasmAssets();
    const slices = [...this.recorder.completedSlices];

    const stagingDir = options.outputZipPath.replace(/\.zip$/i, "") + "-staging-" + Date.now();
    fs.mkdirSync(stagingDir, { recursive: true });

    const dir01 = path.join(stagingDir, "01-stack-and-dependencies");
    const dir02 = path.join(stagingDir, "02-ui-and-design-system");
    const dir03 = path.join(stagingDir, "03-core-engines-and-stores");
    const dir04 = path.join(stagingDir, "04-feature-slices");
    const dir05 = path.join(stagingDir, "05-backend-specification");
    const dir06 = path.join(stagingDir, "06-verification-and-replay");

    for (const d of [dir01, dir02, dir03, dir04, dir05, dir06]) {
      fs.mkdirSync(d, { recursive: true });
    }

    // --- STAGE 1: Stack & NPM Package Fingerprinting ---
    emit(
      "Fingerprint Stack",
      18,
      `Fingerprinting NPM packages across ${scripts.length} captured JS chunks...`
    );
    const detectedPackages = this.fingerprinter.detectPackages(scripts);
    fs.writeFileSync(
      path.join(dir01, "detected-packages.json"),
      JSON.stringify(
        {
          detectedCount: detectedPackages.length,
          packages: detectedPackages,
          metaFramework: fullBridgeSnapshot?.metaFramework || null
        },
        null,
        2
      ),
      "utf8"
    );
    fs.writeFileSync(
      path.join(dir01, "route-and-navigation-map.json"),
      JSON.stringify(coverageGaps, null, 2),
      "utf8"
    );

    // --- STAGE 2: 1:1 UI, Multi-Frame Canvas Iframes, CSSOM, Screenshots & Motion ---
    emit(
      "Extract 1:1 UI, CSSOM & Canvas Iframes",
      30,
      "Writing CSSOM stylesheets, iframe artboards, PNG screenshots, DOMSnapshot boxes, and Fiber hierarchy..."
    );
    const viewsDir = path.join(dir02, "baseline-views");
    const screenshotsDir = path.join(dir02, "screenshots");
    const canvasIframesDir = path.join(dir02, "canvas-iframes");
    fs.mkdirSync(viewsDir, { recursive: true });
    fs.mkdirSync(screenshotsDir, { recursive: true });
    fs.mkdirSync(canvasIframesDir, { recursive: true });

    let screenshotsCaptured = 0;
    if (baselineView.screenshotPngBase64) {
      fs.writeFileSync(
        path.join(screenshotsDir, "00-workspace-baseline.png"),
        Buffer.from(baselineView.screenshotPngBase64, "base64")
      );
      screenshotsCaptured++;
    }

    // Save `<canvas>` PNG bitmaps if any 2D/WebGL canvas surfaces exist
    for (const surf of baselineView.canvasSurfaces) {
      if (surf.dataUrlPng && surf.dataUrlPng.includes(",")) {
        const b64 = surf.dataUrlPng.split(",")[1];
        if (b64) {
          fs.writeFileSync(
            path.join(screenshotsDir, `canvas-surface-${surf.canvasId.replace(/[^A-Za-z0-9_-]/g, "_")}.png`),
            Buffer.from(b64, "base64")
          );
          screenshotsCaptured++;
        }
      }
    }

    // Save every child `<iframe>` artboard (e.g. Webflow `#site-iframe-next` canvas!) as standalone 1:1 HTML + CSS!
    baselineView.iframeArtboards.forEach((art, idx) => {
      const safeName = art.nameOrId.replace(/[^A-Za-z0-9_-]/g, "_");
      if (art.standaloneSrcdocHtml) {
        fs.writeFileSync(
          path.join(canvasIframesDir, `artboard-${idx + 1}-${safeName}.html`),
          art.standaloneSrcdocHtml,
          "utf8"
        );
      } else if (art.domExactHtml) {
        fs.writeFileSync(
          path.join(canvasIframesDir, `artboard-${idx + 1}-${safeName}.html`),
          art.domExactHtml,
          "utf8"
        );
      }
      if (art.combinedCssText) {
        fs.writeFileSync(
          path.join(canvasIframesDir, `artboard-${idx + 1}-${safeName}.css`),
          art.combinedCssText,
          "utf8"
        );
      }
    });

    const tokensObj: any = baselineView.designTokens || {};
    const cssVarsObj: Record<string, string> = tokensObj.cssCustomProperties || {};
    const cssTokensLines = [
      "/* Extracted CSS Custom Properties, Font-Faces & Keyframes (ExactApp Cloner Desktop v4.0) */",
      ":root {",
      ...Object.entries(cssVarsObj).map(([k, v]) => `  ${k}: ${v};`),
      "}",
      "",
      ...((tokensObj.fontFaces || []) as string[]),
      "",
      ...Object.values((tokensObj.keyframes || {}) as Record<string, string>)
    ];
    fs.writeFileSync(path.join(dir02, "tokens.css"), cssTokensLines.join("\n"), "utf8");

    if (baselineView.combinedCssomText) {
      fs.writeFileSync(
        path.join(dir02, "captured-cssom-bundle.css"),
        baselineView.combinedCssomText,
        "utf8"
      );
    }

    if (baselineView.standaloneHtml) {
      fs.writeFileSync(
        path.join(viewsDir, "00-primary-workspace-preview.html"),
        baselineView.standaloneHtml,
        "utf8"
      );
    } else if (baselineView.domExactHtml) {
      fs.writeFileSync(
        path.join(viewsDir, "00-primary-workspace-dom.html"),
        baselineView.domExactHtml,
        "utf8"
      );
    }

    fs.writeFileSync(
      path.join(dir02, "panel-layout-blueprint.json"),
      JSON.stringify(
        {
          viewport: baselineView.viewport,
          appShellTopology: baselineView.appShellTopology || null,
          computedPalette: tokensObj.computedPalette || null,
          iframeArtboardsMeta: baselineView.iframeArtboards.map((a) => ({
            frameId: a.frameId,
            nameOrId: a.nameOrId,
            rect: a.rect,
            nodeCount: a.nodeCount,
            isCanvasArtboard: a.isCanvasArtboard
          })),
          canvasSurfacesMeta: baselineView.canvasSurfaces.map((c) => ({
            canvasId: c.canvasId,
            selector: c.selector,
            contextType: c.contextType,
            width: c.width,
            height: c.height,
            cssRect: c.cssRect
          }))
        },
        null,
        2
      ),
      "utf8"
    );

    if (baselineView.cdpDomSnapshotSummary) {
      fs.writeFileSync(
        path.join(dir02, "cdp-dom-layout-snapshot.json"),
        JSON.stringify(baselineView.cdpDomSnapshotSummary, null, 2),
        "utf8"
      );
    }

    fs.writeFileSync(
      path.join(dir02, "component-hierarchy.json"),
      JSON.stringify(
        {
          appShellTopology: baselineView.appShellTopology || null,
          frameworkAndStores: fullBridgeSnapshot?.frameworkAndStores || null
        },
        null,
        2
      ),
      "utf8"
    );

    fs.writeFileSync(
      path.join(dir02, "motion-and-interactions.json"),
      JSON.stringify(
        {
          waapiAnimations: baselineView.waapiAnimations,
          motionEngines: fullBridgeSnapshot?.motionEngines || null,
          keyboardShortcuts: fullBridgeSnapshot?.appLogic?.keyboardShortcuts || []
        },
        null,
        2
      ),
      "utf8"
    );

    // --- STAGE 3: Core Engines, Webpack-5 Unpacking, Client Editor Blueprint, Workers & WASM ---
    emit(
      "Unpack Bundles & Synthesize Editor Engine",
      48,
      "Unpacking Webpack/Vite chunks (up to 32 MB), synthesizing Client Visual Editor & Canvas Blueprint, and inspecting WASM..."
    );

    const recoveredSources = this.unpacker.recoverSourceMaps(scripts);
    if (recoveredSources.length > 0) {
      const recDir = path.join(dir03, "recovered-sources");
      for (const rec of recoveredSources) {
        const dest = path.join(recDir, rec.originalPath);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, rec.content, "utf8");
      }
    }

    const unpackedModules = await this.unpacker.unpackAndUnminifyAppScripts(scripts);
    const unpackedDir = path.join(dir03, "unpacked-modules");
    fs.mkdirSync(unpackedDir, { recursive: true });
    for (const mod of unpackedModules) {
      const dest = path.join(unpackedDir, mod.relativePath);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, mod.code, "utf8");
    }

    const { blueprint: editorBlueprint, architectureMarkdown } = this.editorSynth.synthesize({
      appTitle: pageInfo.title,
      baselineView,
      bridgeSnapshot: fullBridgeSnapshot,
      coverageGaps,
      detectedPackages,
      slices,
      unpackedModules
    });

    fs.writeFileSync(
      path.join(dir03, "visual-editor-canvas-blueprint.json"),
      JSON.stringify(editorBlueprint, null, 2),
      "utf8"
    );
    fs.writeFileSync(
      path.join(dir03, "CLIENT-EDITOR-ARCHITECTURE.md"),
      architectureMarkdown,
      "utf8"
    );

    const workerScripts = scripts.filter(
      (s) =>
        s.targetType === "worker" ||
        s.targetType === "shared_worker" ||
        s.targetType === "service_worker"
    );
    const workersDir = path.join(dir03, "workers-ipc");
    fs.mkdirSync(workersDir, { recursive: true });
    workerScripts.forEach((ws, idx) => {
      fs.writeFileSync(
        path.join(workersDir, `worker-${idx + 1}-${ws.targetType}.js`),
        `// Origin: ${ws.url}\n${ws.source}`,
        "utf8"
      );
    });
    fs.writeFileSync(
      path.join(workersDir, "ipc-protocols.json"),
      JSON.stringify(
        {
          attachedWorkerAndIframeTargets: this.session
            .getAttachedTargets()
            .filter((t) => t.type !== "page"),
          ipcMessages: fullBridgeSnapshot?.appLogic?.ipcMessages || [],
          dragDropSchemas: fullBridgeSnapshot?.appLogic?.dragDropSchemas || [],
          clipboardSchemas: fullBridgeSnapshot?.appLogic?.clipboardSchemas || []
        },
        null,
        2
      ),
      "utf8"
    );

    fs.writeFileSync(
      path.join(dir03, "state-stores.json"),
      JSON.stringify(
        {
          stores: fullBridgeSnapshot?.frameworkAndStores || null,
          indexedDbSchemas: indexedDbs
        },
        null,
        2
      ),
      "utf8"
    );

    fs.writeFileSync(
      path.join(dir03, "editor-canvas-bindings.json"),
      JSON.stringify(
        {
          archetypes: fullBridgeSnapshot?.archetypes || null,
          inspectorAndBindings: fullBridgeSnapshot?.appLogic || null,
          editorBlueprintSummary: {
            detectedEditorKind: editorBlueprint.detectedEditorKind,
            isolationModel: editorBlueprint.canvasEngineSpec.isolationModel,
            discoveredCapabilities: editorBlueprint.discoveredEditorCapabilities
          }
        },
        null,
        2
      ),
      "utf8"
    );

    const wasmBridge = new WasmDecompilerBridge(this.toolchain);
    const wasmArtifacts = wasmBridge.decompileAllWasm(
      wasmAssets,
      scripts,
      path.join(dir03, "wasm-engines")
    );
    if (wasmArtifacts.length > 0) {
      fs.writeFileSync(
        path.join(dir03, "wasm-engines", "wasm-manifest.json"),
        JSON.stringify(wasmArtifacts, null, 2),
        "utf8"
      );
    }

    // --- STAGE 4: Per-Feature V8 Coverage AST Slices + Canvas Mutations + Screenshots ---
    emit(
      "Slice Feature Logic",
      66,
      `Slicing exact V8-covered AST functions & canvas mutations across ${slices.length} Feature Slice(s)...`
    );

    for (const slice of slices) {
      const sliceDir = path.join(dir04, slice.slug);
      const execCodeDir = path.join(sliceDir, "executed-code");
      fs.mkdirSync(execCodeDir, { recursive: true });

      const slicedFiles = await this.unpacker.sliceExecutedCodeForFeature(slice, scripts);
      for (const sf of slicedFiles) {
        const dest = path.join(execCodeDir, sf.relativePath);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, sf.code, "utf8");
      }

      if (slice.viewAfter?.screenshotPngBase64) {
        fs.writeFileSync(
          path.join(sliceDir, "screenshot-after.png"),
          Buffer.from(slice.viewAfter.screenshotPngBase64, "base64")
        );
        screenshotsCaptured++;
      }

      if (slice.viewAfter?.standaloneHtml) {
        fs.writeFileSync(
          path.join(viewsDir, `${slice.slug}-preview.html`),
          slice.viewAfter.standaloneHtml,
          "utf8"
        );
      }

      if (slice.viewAfter?.pinnedPopovers?.length) {
        const popDir = path.join(sliceDir, "pinned-popovers");
        fs.mkdirSync(popDir, { recursive: true });
        slice.viewAfter.pinnedPopovers.forEach((pop, pIdx) => {
          fs.writeFileSync(
            path.join(popDir, `popover-${pIdx + 1}-${pop.id}.html`),
            pop.html,
            "utf8"
          );
        });
      }

      fs.writeFileSync(
        path.join(sliceDir, "state-and-db-diff.json"),
        JSON.stringify(
          {
            stateDiffs: slice.stateDiffs,
            canvasDomMutations: slice.canvasDomMutations,
            storageDiff: slice.storageDiff,
            userEffects: slice.userEffects
          },
          null,
          2
        ),
        "utf8"
      );

      fs.writeFileSync(
        path.join(sliceDir, "network-exchange.json"),
        JSON.stringify(
          {
            httpExchanges: slice.httpExchanges,
            wsFrames: slice.wsFrames,
            sseEvents: slice.sseEvents,
            workerIpcMessages: slice.workerIpcMessages
          },
          null,
          2
        ),
        "utf8"
      );

      fs.writeFileSync(
        path.join(sliceDir, "SPEC.md"),
        this.buildFeatureSliceSpecMarkdown(slice, slicedFiles),
        "utf8"
      );
    }

    // --- STAGE 5: Backend Protocol & Prisma Database Synthesis ---
    emit(
      "Synthesize Backend",
      80,
      "Generating OpenAPI 3.1, GraphQL SDL, Realtime WebSocket specs, and Prisma DB schema..."
    );

    const protoResult = this.protoSynth.synthesizeAll({
      appTitle: pageInfo.title,
      pageUrl: pageInfo.url,
      httpExchanges: this.session.allHttpExchanges,
      wsFrames: this.session.allWsFrames,
      sseEvents: this.session.allSseEvents,
      scripts,
      authMechanisms: this.session.redactor.getObservedAuthMechanisms()
    });

    const harPath = path.join(dir06, "sanitized-session.har");
    fs.writeFileSync(harPath, JSON.stringify(protoResult.harObject, null, 2), "utf8");
    fs.writeFileSync(path.join(dir05, "openapi.yaml"), protoResult.openApiYaml, "utf8");
    fs.writeFileSync(
      path.join(dir05, "graphql-schema.graphql"),
      protoResult.graphQlSchemaSdl,
      "utf8"
    );
    fs.writeFileSync(
      path.join(dir05, "realtime-protocol.json"),
      JSON.stringify(protoResult.realtimeProtocol, null, 2),
      "utf8"
    );

    const dbResult = this.dbInferencer.inferPrismaSchema({
      httpExchanges: this.session.allHttpExchanges,
      indexedDbs
    });
    fs.writeFileSync(
      path.join(dir05, "inferred-database.prisma"),
      dbResult.prismaSchema,
      "utf8"
    );

    const logicMatrixMd = this.dbInferencer.buildEndpointLogicMatrixMarkdown({
      httpExchanges: this.session.allHttpExchanges,
      slices
    });
    fs.writeFileSync(path.join(dir05, "endpoint-logic-matrix.md"), logicMatrixMd, "utf8");

    // --- STAGE 6: Self-Contained Verification Harness, Mock Replay Server & Obligation Ledger ---
    emit(
      "Build Verification Harness",
      90,
      "Generating runnable Node.js Mock Replay Server, Contract Verifier, and Client+Backend Obligation Ledger..."
    );

    const verifyResult = this.verifierBuilder.buildVerificationHarness({
      harFilePath: harPath,
      verificationOutDir: dir06,
      httpExchanges: this.session.allHttpExchanges,
      slices,
      detectedPackages,
      wasmArtifacts,
      editorBlueprint
    });

    // --- STAGE 7: Master Agent Conductor Prompt & Manifest ---
    emit(
      "Generate Master Prompt & ZIP",
      95,
      "Writing Visual-Editor-First 00-START-HERE-AGENT.md, auditing zero secret leaks, and zipping clone.zip..."
    );

    const manifestObj = {
      generator: "ExactApp Cloner Desktop v4.0 (Self-Contained Multi-Frame Visual Editor & Full-Stack Engine)",
      generatedAtIso: new Date().toISOString(),
      targetApplication: {
        title: pageInfo.title,
        url: this.session.redactor.redactUrl(pageInfo.url),
        detectedEditorKind: editorBlueprint.detectedEditorKind,
        canvasIsolationModel: editorBlueprint.canvasEngineSpec.isolationModel
      },
      authMechanismsObserved: this.session.redactor.getObservedAuthMechanisms(),
      counts: {
        scriptsCaptured: scripts.length,
        stylesheetsCaptured: stylesheets.length,
        iframeArtboardsCaptured: baselineView.iframeArtboards.length,
        canvasSurfacesCaptured: baselineView.canvasSurfaces.length,
        screenshotsCaptured,
        unpackedModules: unpackedModules.length,
        recoveredSourceMapFiles: recoveredSources.length,
        wasmModulesDecompiled: wasmArtifacts.length,
        workerTargetsCaptured: workerScripts.length,
        detectedNpmPackages: detectedPackages.length,
        featureSlices: slices.length,
        restEndpoints: protoResult.restEndpointsCount,
        graphQlOperations: protoResult.graphQlOperationsCount,
        webSocketFrames: this.session.allWsFrames.length,
        prismaModels: dbResult.modelsCount,
        obligationsTotal: verifyResult.obligationsCount,
        contractFixturesTotal: verifyResult.contractFixturesCount,
        secretsRedacted: this.session.redactor.getRedactedCount()
      },
      verification: verifyResult
    };

    fs.writeFileSync(
      path.join(stagingDir, "manifest.json"),
      JSON.stringify(manifestObj, null, 2),
      "utf8"
    );

    fs.writeFileSync(
      path.join(stagingDir, "00-START-HERE-AGENT.md"),
      this.buildMasterAgentConductorPrompt(
        manifestObj,
        editorBlueprint,
        detectedPackages,
        slices
      ),
      "utf8"
    );

    this.scrubAnyResidualLeaksInDirectory(stagingDir);

    fs.mkdirSync(path.dirname(options.outputZipPath), { recursive: true });
    await this.zipDirectory(stagingDir, options.outputZipPath);

    const zipBuf = fs.readFileSync(options.outputZipPath);
    const sha256 = crypto.createHash("sha256").update(zipBuf).digest("hex");

    emit("Complete", 100, `Compiled clone.zip (${(zipBuf.length / 1024).toFixed(1)} KB)`);

    return {
      zipFilePath: options.outputZipPath,
      stagingDirPath: stagingDir,
      byteSize: zipBuf.length,
      sha256,
      featureSlicesCompiled: slices.length,
      iframeArtboardsCompiled: baselineView.iframeArtboards.length,
      stylesheetsCaptured: stylesheets.length,
      screenshotsCaptured,
      unpackedModulesCount: unpackedModules.length,
      recoveredSourceFilesCount: recoveredSources.length,
      wasmDecompiledCount: wasmArtifacts.length,
      restEndpointsCount: protoResult.restEndpointsCount,
      graphqlOperationsCount: protoResult.graphQlOperationsCount,
      prismaModelsCount: dbResult.modelsCount,
      editorBlueprintGenerated: true,
      verificationHarnessGenerated: verifyResult.mockReplayEnvGenerated,
      secretsRedactedCount: this.session.redactor.getRedactedCount(),
      completedAtIso: new Date().toISOString()
    };
  }

  private buildFeatureSliceSpecMarkdown(
    slice: FeatureSliceRecord,
    slicedFiles: Array<{
      relativePath: string;
      targetType: string;
      matchedFunctions: string[];
      includedDependencies: string[];
    }>
  ): string {
    const lines: string[] = [
      `# Feature Slice #${slice.index}: ${slice.name}`,
      "",
      `- **Slice ID:** \`${slice.slug}\``,
      `- **Route Transition:** \`${slice.urlBefore}\` -> \`${slice.urlAfter}\``,
      `- **Duration:** ${slice.durationMs} ms`,
      `- **V8 Executed Functions Isolated:** ${slice.coverageDeltas.length}`,
      `- **Canvas & DOM/Style Mutations:** ${slice.canvasDomMutations.length}`,
      `- **State Store Mutations:** ${slice.stateDiffs.length}`,
      `- **IndexedDB / LocalStorage Mutations:** ${
        slice.storageDiff.indexedDbChanges.length + slice.storageDiff.localStorageChanges.length
      }`,
      `- **HTTP API Calls:** ${slice.httpExchanges.length} | **WebSocket Frames:** ${slice.wsFrames.length} | **SSE Events:** ${slice.sseEvents.length}`,
      `- **Pinned Transient Overlays/Popovers:** ${slice.viewAfter?.pinnedPopovers.length ?? 0}`,
      `- **Visual Screenshot After Action:** ${
        slice.viewAfter?.screenshotPngBase64 ? "`./screenshot-after.png`" : "not available"
      }`,
      "",
      "## 1. Executed Proprietary Code & 3-Hop Closures (`./executed-code/`)",
      ""
    ];

    if (slicedFiles.length === 0) {
      lines.push(
        "_No non-vendor JS execution delta was recorded for this slice (pure CSS/DOM or cached state transition)._"
      );
    } else {
      for (const f of slicedFiles) {
        lines.push(
          `- **\`./executed-code/${f.relativePath}\`** (${f.targetType}):`,
          `  - Executed functions: ${
            f.matchedFunctions.map((fn) => `\`${fn}\``).join(", ") || "(module scope)"
          }`,
          `  - 3-hop helper closures included: ${
            f.includedDependencies.map((d) => `\`${d}\``).join(", ") || "none"
          }`
        );
      }
    }

    lines.push("", "## 2. Live Canvas & DOM Mutations (`./state-and-db-diff.json`)", "");
    if (slice.canvasDomMutations.length === 0) {
      lines.push("- No direct DOM/style attribute mutation recorded on canvas during this slice.");
    } else {
      for (const cm of slice.canvasDomMutations.slice(0, 25)) {
        lines.push(
          `- \`[${cm.targetFrame.toUpperCase()} :: ${cm.mutationType}]\` \`${cm.selector}\`: ${
            cm.afterSummary || cm.beforeSummary || ""
          }`
        );
      }
    }

    lines.push("", "## 3. Client State & Database Mutations (`./state-and-db-diff.json`)", "");
    if (slice.stateDiffs.length === 0) {
      lines.push("- No React Fiber / Zustand / Redux path-level state diff detected.");
    } else {
      for (const sd of slice.stateDiffs.slice(0, 20)) {
        lines.push(
          `- \`[${sd.changeType.toUpperCase()}] ${sd.storeId}.${sd.path}\`: \`${JSON.stringify(
            sd.beforeValue
          )?.slice(0, 120)}\` -> \`${JSON.stringify(sd.afterValue)?.slice(0, 120)}\``
        );
      }
    }

    lines.push("", "## 4. Network & Realtime Exchanges (`./network-exchange.json`)", "");
    if (slice.httpExchanges.length === 0 && slice.wsFrames.length === 0) {
      lines.push("- Pure client-side execution (0 network calls triggered during this slice — implement 100% in client state & canvas!).");
    } else {
      for (const h of slice.httpExchanges) {
        lines.push(
          `- **HTTP \`${h.method} ${h.pathname}\`** -> \`${h.status} ${h.statusText}\` (${h.durationMs} ms)`
        );
      }
      for (const w of slice.wsFrames.slice(0, 15)) {
        lines.push(
          `- **WebSocket \`[${w.direction.toUpperCase()}]\`** (${w.decodedFormat || "frame"}): \`${JSON.stringify(
            w.decodedPreview ?? w.payloadData.slice(0, 140)
          )}\``
        );
      }
    }

    lines.push("");
    return lines.join("\n");
  }

  private buildMasterAgentConductorPrompt(
    manifest: any,
    editorBlueprint: VisualEditorCanvasBlueprint,
    packages: Array<{ name: string; category: string; confidence: string }>,
    slices: FeatureSliceRecord[]
  ): string {
    const pkgList =
      packages.length > 0
        ? packages
            .map((p) => `- \`${p.name}\` (${p.category}, confidence: ${p.confidence})`)
            .join("\n")
        : "- Modern React 19 + TypeScript + Zustand + Tailwind CSS stack";

    const sliceList =
      slices.length > 0
        ? slices
            .map(
              (s) =>
                `1. **\`04-feature-slices/${s.slug}/SPEC.md\`** — *${s.name}* (${s.coverageDeltas.length} V8 functions, ${s.canvasDomMutations.length} canvas mutations, ${s.stateDiffs.length} state diffs, ${s.httpExchanges.length} HTTP)`
            )
            .join("\n")
        : "- Reconstruct all interactive editor, canvas, inspector, and persistence workflows from `03-core-engines-and-stores/CLIENT-EDITOR-ARCHITECTURE.md` and folders 01–06.";

    return `# 00 — START HERE: Autonomous 1:1 Client-Side Canvas, Visual Editor & Full-Stack Reconstruction Blueprint

You are reconstructing a **100% functionally accurate, pixel-faithful, clean-room implementation** of **${
      manifest.targetApplication.title || "the captured web application"
    }** (\`${manifest.targetApplication.url || "live session"}\`).

- **Detected Application Architecture:** \`${editorBlueprint.detectedEditorKind}\`
- **Canvas Isolation Model:** \`${editorBlueprint.canvasEngineSpec.isolationModel}\` (${
      manifest.counts.iframeArtboardsCaptured
    } live iframe artboard(s), ${manifest.counts.stylesheetsCaptured} CSSOM stylesheet(s), ${
      manifest.counts.screenshotsCaptured
    } visual screenshot(s))

> **NON-NEGOTIABLE RULE — CLIENT-SIDE EDITOR & INTERACTIVE CANVAS PARITY FIRST:**
> Never build fake static sidebars or an empty center canvas! Look at \`02-ui-and-design-system/screenshots/00-workspace-baseline.png\`, \`02-ui-and-design-system/canvas-iframes/\`, and \`03-core-engines-and-stores/CLIENT-EDITOR-ARCHITECTURE.md\`. Both **the multi-panel Editor Studio** AND **the live interactive Canvas Artboard that runs on the client side** must work end-to-end with real element selection, hover/resize gizmos, drag-and-drop insertion, Navigator tree reordering, responsive breakpoint switching, 2-way CSS class & style editing, inline text editing, undo/redo history, live preview mode, and clean HTML/CSS/React code export!

---

## Mandatory 5-Phase Execution Playbook (Follow Strictly in Order)

### Phase 1 — Visual Ground Truth, Design System & Stack Setup (\`01-stack-and-dependencies/\` & \`02-ui-and-design-system/\`)
1. Inspect \`02-ui-and-design-system/screenshots/00-workspace-baseline.png\`, \`02-ui-and-design-system/panel-layout-blueprint.json\`, and \`02-ui-and-design-system/baseline-views/00-primary-workspace-preview.html\`.
2. Import extracted CSS custom properties and \`@keyframes\` from \`02-ui-and-design-system/tokens.css\` (and reference \`captured-cssom-bundle.css\` + \`cdp-dom-layout-snapshot.json\` for exact panel dimensions, colors, borders, and typography).
3. Install detected open-source libraries directly instead of reinventing vendor primitives:
${pkgList}

### Phase 2 — Client-Side Scene Graph, Live Canvas Artboard & Bidirectional Inspector (\`03-core-engines-and-stores/\`)
1. Read **\`03-core-engines-and-stores/CLIENT-EDITOR-ARCHITECTURE.md\`** and **\`03-core-engines-and-stores/visual-editor-canvas-blueprint.json\`** completely BEFORE writing UI components.
2. Build the client-side **Document Scene-Graph Store + CSS Class Cascade + Transaction Undo/Redo Stack** (\`state-stores.json\` & \`editor-canvas-bindings.json\`), backed by IndexedDB/localStorage so work persists immediately on the client.
3. Seed the initial editable canvas document using the captured artboard markup & styles in \`02-ui-and-design-system/canvas-iframes/\` so the canvas renders rich, real content on startup.
4. Build the **Live Interactive Canvas Engine** (\`${editorBlueprint.canvasEngineSpec.isolationModel}\`):
   - Real-time \`<style>\` sheet compilation inside the canvas for base classes, combo classes, \`:hover\` states, and responsive breakpoints (\`Desktop\`, \`Tablet\`, \`Mobile Landscape\`, \`Mobile Portrait\`).
   - Interactive hover outline, selection box with parent/duplicate/delete toolbar & resize handles, drag-and-drop insertion indicators, double-click \`contenteditable\` text editing, and bottom DOM breadcrumb trail.
5. Wire **100% of Left Panels** (Add Elements palette, Navigator hierarchy tree with drag-reparenting, Pages, Assets) and **Right Inspector Panels** (Class selector, Layout Flex/Grid, Spacing Box-Model, Size, Position, Typography, Backgrounds, Borders, Effects, Element Settings, Interactions) bidirectionally to the canvas store!
6. Integrate any Web Workers (\`03-core-engines-and-stores/workers-ipc/\`) and WebAssembly modules (\`03-core-engines-and-stores/wasm-engines/\`).

### Phase 3 — Feature-by-Feature Logic & Interaction Slices (\`04-feature-slices/\`)
Implement and verify every recorded Feature Slice using its V8-sliced AST closures (\`executed-code/\`), canvas DOM/style mutations (\`state-and-db-diff.json\`), pinned popovers, and post-action screenshots:
${sliceList}

### Phase 4 — Full-Stack Persistence, API Routes & Realtime Sync (\`05-backend-specification/\`)
1. Implement REST endpoints in \`05-backend-specification/openapi.yaml\`, GraphQL operations in \`graphql-schema.graphql\`, and WebSocket/SSE channels in \`realtime-protocol.json\`.
2. Persist server entities using \`05-backend-specification/inferred-database.prisma\` and \`endpoint-logic-matrix.md\`, ensuring the client editor works smoothly both offline/local-first and synced with the backend.

### Phase 5 — End-to-End Verification & Obligation Audit (\`06-verification-and-replay/\`)
1. Walk every item in \`06-verification-and-replay/obligation-ledger.json\` (covering \`client_canvas_and_editor\`, \`feature_slice\`, \`dependency\`, \`wasm_engine\`, and \`backend_endpoint\`).
2. Run \`node 06-verification-and-replay/mock-replay-env/verify-contracts.mjs <your-app-url>\` and browser interaction checks until **100% of canvas, editor, inspector, undo/redo, preview/export, and API obligations pass with zero placeholder stubs**.
`;
  }

  private scrubAnyResidualLeaksInDirectory(rootDir: string): void {
    const redactor = new SecretRedactor();
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (/\.(json|md|yaml|yml|har|js|mjs|ts|html|css|graphql|txt)$/i.test(entry.name)) {
          const content = fs.readFileSync(full, "utf8");
          const leaks = SecretRedactor.findUnredactedLeaks(content);
          if (leaks.length > 0) {
            fs.writeFileSync(full, redactor.redactString(content), "utf8");
          }
        }
      }
    };
    walk(rootDir);
  }

  private async zipDirectory(sourceDir: string, outZipPath: string): Promise<void> {
    const zip = new AdmZip();
    zip.addLocalFolder(sourceDir);
    zip.writeZip(outZipPath);
  }
}
