import type {
  BrowserSessionManager,
  V8RawScriptCoverage
} from "../cdp/BrowserSessionManager";
import type {
  CanvasDomMutationRecord,
  CapturedHttpExchange,
  CapturedSseEvent,
  CapturedWebSocketFrame,
  CoverageGapReport,
  DomAndMotionViewSnapshot,
  FeatureSliceRecord,
  IndexedDbDatabaseSnapshot,
  V8FunctionCoverageDelta,
  V8RangeDelta
} from "../../shared/types";

interface ActiveSliceBaseline {
  id: string;
  index: number;
  name: string;
  slug: string;
  startedAtMs: number;
  startedAtIso: string;
  urlBefore: string;
  coverageBefore: V8RawScriptCoverage[];
  localStorageBefore: Record<string, string>;
  indexedDbBefore: IndexedDbDatabaseSnapshot[];
  httpStartIndex: number;
  wsStartIndex: number;
  sseStartIndex: number;
  pinnedPopovers: DomAndMotionViewSnapshot["pinnedPopovers"];
}

export class DifferentialSliceRecorder {
  private activeBaseline: ActiveSliceBaseline | null = null;
  public readonly completedSlices: FeatureSliceRecord[] = [];
  private readonly visitedRoutes = new Set<string>();
  private readonly discoveredRoutes = new Set<string>();
  private readonly discoveredControls = new Map<
    string,
    {
      selector: string;
      label: string;
      role: string;
      frameContext?: "main" | "iframe_canvas";
      recorded: boolean;
    }
  >();

  constructor(private readonly session: BrowserSessionManager) {}

  public isRecording(): boolean {
    return this.activeBaseline !== null;
  }

  public getActiveSliceInfo(): { id: string; name: string; startedAtMs: number } | null {
    if (!this.activeBaseline) return null;
    return {
      id: this.activeBaseline.id,
      name: this.activeBaseline.name,
      startedAtMs: this.activeBaseline.startedAtMs
    };
  }

  public async refreshCoverageGaps(): Promise<CoverageGapReport> {
    const info = this.session.getActivePageInfo();
    if (info.url) {
      try {
        const u = new URL(info.url);
        this.visitedRoutes.add(u.pathname);
        this.discoveredRoutes.add(u.pathname);
      } catch {
        // ignore
      }
    }

    const discovered = await this.session.discoverRoutesAndInteractiveControls();
    for (const r of discovered.routes) {
      this.discoveredRoutes.add(r);
    }
    for (const c of discovered.controls) {
      const key = `${c.frameContext || "main"}::${c.selector}::${c.label}`;
      if (!this.discoveredControls.has(key)) {
        this.discoveredControls.set(key, { ...c, recorded: false });
      }
    }

    const allRoutes = Array.from(this.discoveredRoutes).sort();
    const visited = Array.from(this.visitedRoutes).sort();
    const unvisited = allRoutes.filter((r) => !this.visitedRoutes.has(r));

    return {
      discoveredRoutes: allRoutes,
      visitedRoutes: visited,
      unvisitedRoutes: unvisited,
      interactiveControls: Array.from(this.discoveredControls.values())
    };
  }

  private slugify(text: string): string {
    return (
      text
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48) || "feature-slice"
    );
  }

  public async startSlice(name: string): Promise<{ id: string; name: string }> {
    if (this.activeBaseline) {
      await this.stopSlice();
    }

    const index = this.completedSlices.length + 1;
    const cleanName = name.trim() || `Feature Slice ${index}`;
    const slug = `${String(index).padStart(2, "0")}-${this.slugify(cleanName)}`;
    const id = `slice-${Date.now()}-${index}`;

    // Prime PageBridge internal previous-state & clear mutation buffers across Main + Canvas Iframe!
    await this.session.queryPageBridge("quick_delta");

    const [coverageBefore, localStorageBefore, indexedDbBefore] = await Promise.all([
      this.session.takeAllTargetsPreciseCoverage(),
      this.session.snapshotLocalStorage(),
      this.session.snapshotIndexedDb()
    ]);

    const pageInfo = this.session.getActivePageInfo();
    try {
      this.visitedRoutes.add(new URL(pageInfo.url).pathname);
    } catch {
      // ignore
    }

    this.activeBaseline = {
      id,
      index,
      name: cleanName,
      slug,
      startedAtMs: Date.now(),
      startedAtIso: new Date().toISOString(),
      urlBefore: pageInfo.url,
      coverageBefore,
      localStorageBefore,
      indexedDbBefore,
      httpStartIndex: this.session.allHttpExchanges.length,
      wsStartIndex: this.session.allWsFrames.length,
      sseStartIndex: this.session.allSseEvents.length,
      pinnedPopovers: []
    };

    this.session.setActiveSliceId(id);
    return { id, name: cleanName };
  }

  public async pinTransientPopoverInActiveSlice(label?: string): Promise<boolean> {
    if (!this.activeBaseline) return false;
    const pinned = await this.session.pinActiveTransientPopover(label);
    if (!pinned) return false;
    this.activeBaseline.pinnedPopovers.push(pinned);
    return true;
  }

  public async stopSlice(): Promise<FeatureSliceRecord | null> {
    const base = this.activeBaseline;
    if (!base) return null;
    this.activeBaseline = null;
    this.session.setActiveSliceId(null);

    const [coverageAfter, bridgeDelta, localStorageAfter, indexedDbAfter, viewAfter] =
      await Promise.all([
        this.session.takeAllTargetsPreciseCoverage(),
        this.session.queryPageBridge("quick_delta"),
        this.session.snapshotLocalStorage(),
        this.session.snapshotIndexedDb(),
        this.session.captureDomAndMotionView(base.pinnedPopovers)
      ]);

    const coverageDeltas = this.computeV8CoverageDeltas(base.coverageBefore, coverageAfter);
    const localStorageChanges = this.diffLocalStorage(base.localStorageBefore, localStorageAfter);
    const indexedDbChanges = this.diffIndexedDb(base.indexedDbBefore, indexedDbAfter);

    const httpExchanges: CapturedHttpExchange[] = this.session.allHttpExchanges
      .slice(base.httpStartIndex)
      .filter((e) => !e.url.endsWith(".js") && !e.url.endsWith(".css"));

    const wsFrames: CapturedWebSocketFrame[] = this.session.allWsFrames.slice(base.wsStartIndex);
    const sseEvents: CapturedSseEvent[] = this.session.allSseEvents.slice(base.sseStartIndex);

    const rawStateDiffs: any[] = Array.isArray(bridgeDelta?.stateDiffs?.changes)
      ? bridgeDelta.stateDiffs.changes
      : Array.isArray(bridgeDelta?.stateDiffs)
      ? bridgeDelta.stateDiffs
      : [];

    const stateDiffs: FeatureSliceRecord["stateDiffs"] = rawStateDiffs.slice(0, 120).map((d: any) => ({
      storeId: String(d.storeId || d.store || "app-state"),
      path: String(d.path || d.key || ""),
      changeType:
        d.type === "added" || d.changeType === "added"
          ? "added"
          : d.type === "removed" || d.changeType === "removed"
          ? "removed"
          : "modified",
      beforeValue: d.before ?? d.from ?? null,
      afterValue: d.after ?? d.to ?? d.value ?? null
    }));

    const canvasDomMutations: CanvasDomMutationRecord[] = Array.isArray(
      bridgeDelta?.canvasDomMutations
    )
      ? bridgeDelta.canvasDomMutations.slice(0, 150).map((m: any) => ({
          targetFrame: m.targetFrame === "iframe_canvas" ? "iframe_canvas" : "main",
          selector: String(m.selector || "unknown"),
          mutationType: m.mutationType || "attribute_changed",
          beforeSummary: m.beforeSummary ? String(m.beforeSummary) : undefined,
          afterSummary: m.afterSummary ? String(m.afterSummary) : undefined
        }))
      : [];

    const userEffects: any[] = Array.isArray(bridgeDelta?.effects) ? bridgeDelta.effects : [];

    const lowerName = base.name.toLowerCase();
    for (const [, ctrl] of this.discoveredControls) {
      if (ctrl.label && lowerName.includes(ctrl.label.toLowerCase())) {
        ctrl.recorded = true;
      }
    }
    for (const eff of userEffects) {
      const targetText = String(eff?.targetLabel || eff?.text || "").toLowerCase();
      if (targetText) {
        for (const [, ctrl] of this.discoveredControls) {
          if (ctrl.label.toLowerCase() === targetText) {
            ctrl.recorded = true;
          }
        }
      }
    }

    const pageInfo = this.session.getActivePageInfo();
    try {
      this.visitedRoutes.add(new URL(pageInfo.url).pathname);
    } catch {
      // ignore
    }

    const endedAtMs = Date.now();
    const record: FeatureSliceRecord = {
      id: base.id,
      index: base.index,
      slug: base.slug,
      name: base.name,
      startedAtIso: base.startedAtIso,
      endedAtIso: new Date(endedAtMs).toISOString(),
      durationMs: Math.max(1, endedAtMs - base.startedAtMs),
      urlBefore: base.urlBefore,
      urlAfter: pageInfo.url,
      coverageDeltas,
      stateDiffs,
      canvasDomMutations,
      storageDiff: {
        localStorageChanges,
        indexedDbChanges
      },
      httpExchanges,
      wsFrames,
      sseEvents,
      workerIpcMessages: Array.isArray(bridgeDelta?.appLogic?.ipcMessages)
        ? bridgeDelta.appLogic.ipcMessages
        : [],
      userEffects,
      archetypesAfter:
        bridgeDelta?.archetypes && typeof bridgeDelta.archetypes === "object"
          ? (bridgeDelta.archetypes as Record<string, unknown>)
          : undefined,
      viewAfter
    };

    this.completedSlices.push(record);
    return record;
  }

  private computeV8CoverageDeltas(
    beforeList: V8RawScriptCoverage[],
    afterList: V8RawScriptCoverage[]
  ): V8FunctionCoverageDelta[] {
    const beforeCounts = new Map<string, number>();
    for (const script of beforeList) {
      const sKey = script.url || script.scriptId;
      for (const fn of script.functions || []) {
        for (const r of fn.ranges || []) {
          const rKey = `${sKey}::${fn.functionName}::${r.startOffset}:${r.endOffset}`;
          beforeCounts.set(rKey, Math.max(beforeCounts.get(rKey) ?? 0, r.count));
        }
      }
    }

    const deltas: V8FunctionCoverageDelta[] = [];
    for (const script of afterList) {
      if (
        script.url.startsWith("chrome-extension://") ||
        script.url.startsWith("devtools://")
      ) {
        continue;
      }
      const sKey = script.url || script.scriptId;
      for (const fn of script.functions || []) {
        if (
          fn.functionName.includes("__ExactApp") ||
          fn.functionName === "inspectStateStoresAndFrameworkTree" ||
          fn.functionName === "serializeDocumentCleanly" ||
          fn.functionName === "extractAppShellTopology"
        ) {
          continue;
        }

        const changedRanges: V8RangeDelta[] = [];
        let maxDelta = 0;

        for (const r of fn.ranges || []) {
          const rKey = `${sKey}::${fn.functionName}::${r.startOffset}:${r.endOffset}`;
          const prev = beforeCounts.get(rKey) ?? 0;
          const delta = r.count - prev;
          if (delta > 0) {
            changedRanges.push({
              startOffset: r.startOffset,
              endOffset: r.endOffset,
              beforeCount: prev,
              afterCount: r.count,
              deltaCount: delta
            });
            if (delta > maxDelta) maxDelta = delta;
          }
        }

        if (changedRanges.length > 0) {
          deltas.push({
            scriptId: script.scriptId,
            url: script.url || `inline://${script.targetType}/${script.scriptId}.js`,
            targetType: script.targetType,
            functionName: fn.functionName || "(anonymous)",
            ranges: changedRanges,
            totalDeltaCalls: maxDelta
          });
        }
      }
    }

    return deltas.sort((a, b) => {
      if (a.targetType !== b.targetType) {
        if (a.targetType === "worker") return -1;
        if (b.targetType === "worker") return 1;
      }
      return b.totalDeltaCalls - a.totalDeltaCalls;
    });
  }

  private diffLocalStorage(
    beforeObj: Record<string, string>,
    afterObj: Record<string, string>
  ): Array<{ key: string; before: string | null; after: string | null }> {
    const keys = new Set([...Object.keys(beforeObj), ...Object.keys(afterObj)]);
    const diff: Array<{ key: string; before: string | null; after: string | null }> = [];
    for (const k of keys) {
      const b = k in beforeObj ? beforeObj[k] : null;
      const a = k in afterObj ? afterObj[k] : null;
      if (b !== a) {
        diff.push({ key: k, before: b, after: a });
      }
    }
    return diff;
  }

  private diffIndexedDb(
    beforeDbs: IndexedDbDatabaseSnapshot[],
    afterDbs: IndexedDbDatabaseSnapshot[]
  ): FeatureSliceRecord["storageDiff"]["indexedDbChanges"] {
    const beforeMap = new Map<string, { count: number; jsonSet: Set<string> }>();
    for (const db of beforeDbs) {
      for (const os of db.objectStores) {
        const key = `${db.name}::${os.name}`;
        beforeMap.set(key, {
          count: os.recordCount,
          jsonSet: new Set(os.sampleRecords.map((r) => JSON.stringify(r)))
        });
      }
    }

    const changes: FeatureSliceRecord["storageDiff"]["indexedDbChanges"] = [];
    for (const db of afterDbs) {
      for (const os of db.objectStores) {
        const key = `${db.name}::${os.name}`;
        const prev = beforeMap.get(key);
        const addedSamples = os.sampleRecords.filter(
          (r) => !prev || !prev.jsonSet.has(JSON.stringify(r))
        );
        const prevCount = prev ? prev.count : 0;
        if (prevCount !== os.recordCount || addedSamples.length > 0) {
          changes.push({
            dbName: db.name,
            storeName: os.name,
            beforeCount: prevCount,
            afterCount: os.recordCount,
            addedOrUpdatedSamples: addedSamples.slice(0, 10)
          });
        }
      }
    }
    return changes;
  }

  public deleteSlice(sliceId: string): void {
    const idx = this.completedSlices.findIndex((s) => s.id === sliceId);
    if (idx !== -1) {
      this.completedSlices.splice(idx, 1);
    }
  }
}
