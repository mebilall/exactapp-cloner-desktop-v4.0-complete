export type BrowserChoice = "chrome" | "edge";

export type SessionPhase =
  | "disconnected"
  | "clean_browser_open"
  | "inspector_attached"
  | "recording_slice"
  | "compiling";

export interface CdpTargetSummary {
  targetId: string;
  sessionId?: string;
  type: "page" | "iframe" | "worker" | "shared_worker" | "service_worker" | "other";
  url: string;
  title: string;
}

export interface AuthMechanismMetadata {
  kind:
    | "bearer_jwt"
    | "bearer_opaque"
    | "basic"
    | "cookie_session"
    | "api_key_header"
    | "csrf_header";
  headerOrCookieName: string;
  observedOnOrigin: string;
}

export interface CapturedScriptAsset {
  scriptId: string;
  targetType: CdpTargetSummary["type"];
  targetUrl: string;
  url: string;
  source: string;
  byteLength: number;
  sha256: string;
  sourceMapUrl?: string;
  rawSourceMapJson?: string;
}

export interface CapturedStylesheetAsset {
  styleSheetId: string;
  sessionId?: string;
  targetType: "page" | "iframe";
  frameId?: string;
  sourceUrl: string;
  origin: string;
  isInline: boolean;
  isConstructed: boolean;
  cssText: string;
  ruleCount: number;
}

export interface CapturedWasmAsset {
  id: string;
  url: string;
  byteLength: number;
  sha256: string;
  localFilePath?: string;
  rawBytesBase64?: string;
}

export interface SourceMapRecoveredFile {
  originalPath: string;
  bundleUrl: string;
  content: string;
  byteLength: number;
}

export interface CapturedHttpExchange {
  requestId: string;
  sliceId?: string;
  timestampIso: string;
  startedMs: number;
  durationMs: number;
  method: string;
  url: string;
  origin: string;
  pathname: string;
  resourceType: string;
  requestHeaders: Record<string, string>;
  requestBody?: string;
  status: number;
  statusText: string;
  mimeType: string;
  responseHeaders: Record<string, string>;
  responseBody?: string;
  initiatorType?: string;
  initiatorUrl?: string;
}

export interface CapturedWebSocketFrame {
  requestId: string;
  sliceId?: string;
  timestampIso: string;
  url: string;
  direction: "sent" | "received";
  opcode: number;
  payloadData: string;
  decodedFormat?:
    | "json"
    | "graphql_ws"
    | "msgpack"
    | "protobuf_wire"
    | "yjs_crdt"
    | "text"
    | "binary_base64";
  decodedPreview?: unknown;
}

export interface CapturedSseEvent {
  requestId: string;
  sliceId?: string;
  timestampIso: string;
  url: string;
  eventName: string;
  eventId: string;
  data: string;
}

export interface IndexedDbObjectStoreSnapshot {
  name: string;
  keyPath: unknown;
  autoIncrement: boolean;
  indexes: Array<{ name: string; keyPath: unknown; unique: boolean; multiEntry: boolean }>;
  sampleRecords: unknown[];
  recordCount: number;
}

export interface IndexedDbDatabaseSnapshot {
  securityOrigin: string;
  name: string;
  version: number;
  objectStores: IndexedDbObjectStoreSnapshot[];
}

export interface V8RangeDelta {
  startOffset: number;
  endOffset: number;
  beforeCount: number;
  afterCount: number;
  deltaCount: number;
}

export interface V8FunctionCoverageDelta {
  scriptId: string;
  url: string;
  targetType: CdpTargetSummary["type"];
  functionName: string;
  ranges: V8RangeDelta[];
  totalDeltaCalls: number;
}

export interface PanelRegionGeometry {
  region:
    | "top_toolbar"
    | "left_rail"
    | "left_drawer"
    | "center_canvas"
    | "right_inspector"
    | "bottom_bar"
    | "floating_portal";
  selector: string;
  tagName: string;
  label: string;
  rect: { x: number; y: number; width: number; height: number };
  layoutMode: string;
  backgroundColor: string;
  borderCss: string;
  controlLabels: string[];
}

export interface CapturedIframeArtboardSnapshot {
  frameId: string;
  sessionId?: string;
  url: string;
  title: string;
  nameOrId: string;
  rect: { x: number; y: number; width: number; height: number };
  isCanvasArtboard: boolean;
  domExactHtml: string;
  combinedCssText: string;
  standaloneSrcdocHtml: string;
  nodeCount: number;
  designTokens?: Record<string, unknown>;
  fiberAndState?: Record<string, unknown>;
}

export interface CapturedCanvasSurfaceSnapshot {
  canvasId: string;
  selector: string;
  contextType: "2d" | "webgl" | "webgl2" | "webgpu" | "bitmaprenderer" | "unknown";
  width: number;
  height: number;
  cssRect: { x: number; y: number; width: number; height: number };
  dataUrlPng?: string;
  sceneGraphHint?: string;
}

export interface CdpDomSnapshotSummary {
  documentCount: number;
  totalNodes: number;
  layoutBoxesCount: number;
  computedStyleSamples: Array<{
    nodeName: string;
    attributes: Record<string, string>;
    bounds: [number, number, number, number];
    styles: Record<string, string>;
  }>;
}

export interface DomAndMotionViewSnapshot {
  capturedAtIso: string;
  url: string;
  title: string;
  viewport: { width: number; height: number; devicePixelRatio: number };
  screenshotPngBase64?: string;
  standaloneHtml?: string;
  domExactHtml?: string;
  combinedCssomText?: string;
  cdpDomSnapshotSummary?: CdpDomSnapshotSummary;
  designTokens?: Record<string, unknown>;
  appShellTopology?: {
    panels: PanelRegionGeometry[];
    hasIframeArtboard: boolean;
    hasHtml5Canvas: boolean;
    hasSvgCanvas: boolean;
    editorConfidenceScore: number;
  };
  iframeArtboards: CapturedIframeArtboardSnapshot[];
  canvasSurfaces: CapturedCanvasSurfaceSnapshot[];
  pinnedPopovers: Array<{
    id: string;
    label: string;
    capturedAtIso: string;
    html: string;
    cssBaseline?: string[];
    rect?: { x: number; y: number; width: number; height: number };
    animations?: unknown[];
  }>;
  waapiAnimations: unknown[];
}

export interface CanvasDomMutationRecord {
  targetFrame: "main" | "iframe_canvas";
  selector: string;
  mutationType: "added" | "removed" | "style_changed" | "attribute_changed" | "text_changed";
  beforeSummary?: string;
  afterSummary?: string;
}

export interface FeatureSliceRecord {
  id: string;
  index: number;
  slug: string;
  name: string;
  startedAtIso: string;
  endedAtIso: string;
  durationMs: number;
  urlBefore: string;
  urlAfter: string;
  coverageDeltas: V8FunctionCoverageDelta[];
  stateDiffs: Array<{
    storeId: string;
    path: string;
    changeType: "added" | "modified" | "removed";
    beforeValue: unknown;
    afterValue: unknown;
  }>;
  canvasDomMutations: CanvasDomMutationRecord[];
  storageDiff: {
    localStorageChanges: Array<{ key: string; before: string | null; after: string | null }>;
    indexedDbChanges: Array<{
      dbName: string;
      storeName: string;
      beforeCount: number;
      afterCount: number;
      addedOrUpdatedSamples: unknown[];
    }>;
  };
  httpExchanges: CapturedHttpExchange[];
  wsFrames: CapturedWebSocketFrame[];
  sseEvents: CapturedSseEvent[];
  workerIpcMessages: unknown[];
  userEffects: unknown[];
  archetypesAfter?: Record<string, unknown>;
  viewAfter?: DomAndMotionViewSnapshot;
}

export interface DetectedPackageInfo {
  name: string;
  category:
    | "framework"
    | "visual_dom_editor"
    | "node_graph_canvas"
    | "rich_text_editor"
    | "code_editor"
    | "graphics_2d_3d"
    | "realtime_crdt"
    | "state_management"
    | "validation_schema"
    | "motion_animation"
    | "ui_primitives"
    | "data_fetching";
  detectedVersion?: string;
  confidence: "high" | "medium";
  evidence: string[];
}

export interface CoverageGapReport {
  discoveredRoutes: string[];
  visitedRoutes: string[];
  unvisitedRoutes: string[];
  interactiveControls: Array<{
    selector: string;
    label: string;
    role: string;
    frameContext?: "main" | "iframe_canvas";
    recorded: boolean;
  }>;
}

export interface StudioLiveState {
  phase: SessionPhase;
  browser: BrowserChoice;
  debugPort: number;
  targetUrl: string;
  activePageTitle: string;
  activePageUrl: string;
  attachedTargets: CdpTargetSummary[];
  scriptCount: number;
  stylesheetCount: number;
  iframeCanvasCount: number;
  canvasSurfaceCount: number;
  wasmCount: number;
  sourceMapRecoveredCount: number;
  totalHttpCaptured: number;
  totalWsFramesCaptured: number;
  activeSliceId: string | null;
  activeSliceName: string | null;
  activeSliceStartedAt: number | null;
  slices: Array<{
    id: string;
    index: number;
    name: string;
    slug: string;
    durationMs: number;
    coveredFunctionsCount: number;
    stateDiffCount: number;
    canvasMutationCount: number;
    httpCount: number;
    wsCount: number;
    pinnedPopoversCount: number;
    hasScreenshot: boolean;
  }>;
  detectedPackages: DetectedPackageInfo[];
  coverageGaps: CoverageGapReport;
  toolchain: {
    chromeAvailable: boolean;
    edgeAvailable: boolean;
    wabtAvailable: boolean;
    wabtBinDir: string | null;
    wasmEngineLabel: string;
  };
  lastCompileResult: CompileResultSummary | null;
  lastError: string | null;
}

export interface CompileProgressEvent {
  stage: string;
  percent: number;
  detail: string;
}

export interface CompileResultSummary {
  zipFilePath: string;
  stagingDirPath: string;
  byteSize: number;
  sha256: string;
  featureSlicesCompiled: number;
  iframeArtboardsCompiled: number;
  stylesheetsCaptured: number;
  screenshotsCaptured: number;
  unpackedModulesCount: number;
  recoveredSourceFilesCount: number;
  wasmDecompiledCount: number;
  restEndpointsCount: number;
  graphqlOperationsCount: number;
  prismaModelsCount: number;
  editorBlueprintGenerated: boolean;
  verificationHarnessGenerated: boolean;
  secretsRedactedCount: number;
  completedAtIso: string;
}
