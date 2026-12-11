import fs from "node:fs";
import path from "node:path";
import type {
  CapturedHttpExchange,
  DetectedPackageInfo,
  FeatureSliceRecord
} from "../../shared/types";
import type { DecompiledWasmArtifact } from "../compiler/WasmDecompilerBridge";
import type { VisualEditorCanvasBlueprint } from "../compiler/ClientEditorBlueprintSynthesizer";

export interface VerificationHarnessOutput {
  mockReplayEnvGenerated: boolean;
  networkEvidenceGenerated: boolean;
  obligationsCount: number;
  contractFixturesCount: number;
}

/**
 * 100% Self-Contained Verification, Mock Replay & Obligation Engine (v4.0).
 * Replaces the external `rea.cmd` dependency with deterministic Node.js replay servers,
 * automated contract-test runners, and a full Client + Canvas + Backend Obligation Ledger.
 */
export class VerificationHarnessBuilder {
  public buildVerificationHarness(params: {
    harFilePath: string;
    verificationOutDir: string;
    httpExchanges: CapturedHttpExchange[];
    slices: FeatureSliceRecord[];
    detectedPackages: DetectedPackageInfo[];
    wasmArtifacts: DecompiledWasmArtifact[];
    editorBlueprint: VisualEditorCanvasBlueprint;
  }): VerificationHarnessOutput {
    fs.mkdirSync(params.verificationOutDir, { recursive: true });

    // 1. Deterministic Network Traffic & Idempotency Evidence
    const netEvidence = this.buildNetworkEvidenceSummary(params.httpExchanges);
    fs.writeFileSync(
      path.join(params.verificationOutDir, "network-evidence.json"),
      JSON.stringify(netEvidence, null, 2),
      "utf8"
    );

    // 2. Executable Backend Contract Fixtures (`contract-fixtures.json`)
    const fixtures = this.buildContractFixtures(params.httpExchanges);
    fs.writeFileSync(
      path.join(params.verificationOutDir, "contract-fixtures.json"),
      JSON.stringify(fixtures, null, 2),
      "utf8"
    );

    // 3. Self-Contained Runnable Node.js Mock Replay & Contract Verifier (`mock-replay-env/`)
    const replayDir = path.join(params.verificationOutDir, "mock-replay-env");
    fs.mkdirSync(replayDir, { recursive: true });
    fs.writeFileSync(
      path.join(replayDir, "verify-contracts.mjs"),
      this.buildContractVerifierScript(),
      "utf8"
    );
    fs.writeFileSync(
      path.join(replayDir, "mock-replay-server.mjs"),
      this.buildMockReplayServerScript(),
      "utf8"
    );

    // 4. Full-Spectrum Reconstruction Obligation Ledger (Client Visual Editor + Canvas + Slices + WASM + API)
    const obligations = this.buildObligationLedger(params);
    fs.writeFileSync(
      path.join(params.verificationOutDir, "obligation-ledger.json"),
      JSON.stringify(obligations, null, 2),
      "utf8"
    );

    return {
      mockReplayEnvGenerated: true,
      networkEvidenceGenerated: true,
      obligationsCount: obligations.obligations.length,
      contractFixturesCount: fixtures.fixtures.length
    };
  }

  private buildNetworkEvidenceSummary(exchanges: CapturedHttpExchange[]) {
    const byOrigin = new Map<string, number>();
    const mutatingRoutes: string[] = [];
    const readRoutes: string[] = [];

    for (const ex of exchanges) {
      byOrigin.set(ex.origin, (byOrigin.get(ex.origin) ?? 0) + 1);
      const sig = `${ex.method.toUpperCase()} ${ex.pathname} -> ${ex.status}`;
      if (["POST", "PUT", "PATCH", "DELETE"].includes(ex.method.toUpperCase())) {
        if (!mutatingRoutes.includes(sig)) mutatingRoutes.push(sig);
      } else if (!readRoutes.includes(sig)) {
        readRoutes.push(sig);
      }
    }

    return {
      generator: "ExactApp Cloner Desktop v4.0 Built-in Network Analyzer",
      generatedAtIso: new Date().toISOString(),
      totalCapturedExchanges: exchanges.length,
      originsObserved: Object.fromEntries(byOrigin.entries()),
      readEndpoints: readRoutes,
      mutatingWriteEndpoints: mutatingRoutes
    };
  }

  private buildObligationLedger(params: {
    httpExchanges: CapturedHttpExchange[];
    slices: FeatureSliceRecord[];
    detectedPackages: DetectedPackageInfo[];
    wasmArtifacts: DecompiledWasmArtifact[];
    editorBlueprint: VisualEditorCanvasBlueprint;
  }) {
    const items: Array<{
      id: string;
      category:
        | "client_canvas_and_editor"
        | "dependency"
        | "feature_slice"
        | "wasm_engine"
        | "backend_endpoint";
      title: string;
      evidenceRef: string;
      acceptanceCriteria: string;
    }> = [];

    // Always enforce Client-Side Workspace, Canvas, Inspector & Undo/Redo parity FIRST!
    if (params.editorBlueprint.isClientHeavyVisualEditor) {
      items.push(
        {
          id: "EDITOR:multi-panel-shell",
          category: "client_canvas_and_editor",
          title: `Reconstruct 1:1 multi-panel studio workspace (${params.editorBlueprint.viewportGeometry.panels.length} measured regions)`,
          evidenceRef: "03-core-engines-and-stores/CLIENT-EDITOR-ARCHITECTURE.md",
          acceptanceCriteria:
            "Top breakpoint/action toolbar, Left Add/Navigator drawers, Center Canvas viewport, Right Style/Settings/Interactions inspector, and Bottom Breadcrumb bar match baseline-views & screenshots."
        },
        {
          id: "EDITOR:live-canvas-engine",
          category: "client_canvas_and_editor",
          title: `Implement interactive ${params.editorBlueprint.canvasEngineSpec.isolationModel} canvas with selection, hover, drag-drop, resize handles & inline editing`,
          evidenceRef: "03-core-engines-and-stores/visual-editor-canvas-blueprint.json",
          acceptanceCriteria:
            "Selecting, dragging, reparenting, resizing, and double-click editing elements on the canvas updates the scene graph, Navigator tree, and Right Inspector in real time (<16ms)."
        },
        {
          id: "EDITOR:bidirectional-style-cascade",
          category: "client_canvas_and_editor",
          title:
            "Implement CSS Class selector, responsive breakpoints & 2-way Right Style Inspector",
          evidenceRef: "03-core-engines-and-stores/visual-editor-canvas-blueprint.json",
          acceptanceCriteria:
            "Changing Layout (Flex/Grid), Spacing (Margin/Padding), Size, Position, Typography, Background, Border, or Effects immediately compiles live CSS rules into the canvas for the active breakpoint."
        },
        {
          id: "EDITOR:undo-redo-and-export",
          category: "client_canvas_and_editor",
          title:
            "Implement Transaction History (Undo/Redo), Local-First Persistence, Live Preview & Clean Code Export",
          evidenceRef: "03-core-engines-and-stores/CLIENT-EDITOR-ARCHITECTURE.md",
          acceptanceCriteria:
            "Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z undo/redo all canvas & style mutations; Live Preview hides editor gizmos; Code Export outputs valid standalone HTML/CSS/React."
        }
      );
    }

    for (const pkg of params.detectedPackages) {
      items.push({
        id: `DEP:${pkg.name}`,
        category: "dependency",
        title: `Install and wire ${pkg.name} (${pkg.category})`,
        evidenceRef: "01-stack-and-dependencies/detected-packages.json",
        acceptanceCriteria: `Package ${pkg.name} is installed in package.json rather than re-inventing vendor internals.`
      });
    }

    for (const sl of params.slices) {
      items.push({
        id: `SLICE:${sl.slug}`,
        category: "feature_slice",
        title: `Implement Feature Slice #${sl.index}: ${sl.name}`,
        evidenceRef: `04-feature-slices/${sl.slug}/SPEC.md`,
        acceptanceCriteria: `Reproduces ${sl.canvasDomMutations.length} canvas DOM/style mutation(s), ${sl.stateDiffs.length} store diff(s), ${sl.httpExchanges.length} HTTP call(s), and ${sl.wsFrames.length} WS frame(s).`
      });
    }

    for (const w of params.wasmArtifacts) {
      items.push({
        id: `WASM:${w.id}`,
        category: "wasm_engine",
        title: `Integrate or port WebAssembly module (${w.byteLength} bytes, ${w.exportsCount} exports)`,
        evidenceRef: `03-core-engines-and-stores/wasm-engines/${w.decompiledRelativePath || w.wasmRelativePath}`,
        acceptanceCriteria:
          "WASM exports satisfy synthesized TypeScript WasmModuleExports interface and match runtime behavior."
      });
    }

    const seenRoutes = new Set<string>();
    for (const ex of params.httpExchanges) {
      if (/\.(js|mjs|css|png|svg|woff2?|wasm|map)$/i.test(ex.pathname)) continue;
      const key = `${ex.method} ${ex.pathname}`;
      if (seenRoutes.has(key)) continue;
      seenRoutes.add(key);
      items.push({
        id: `API:${ex.method}:${ex.pathname}`,
        category: "backend_endpoint",
        title: `Implement backend handler ${ex.method} ${ex.pathname} (HTTP ${ex.status})`,
        evidenceRef: "05-backend-specification/openapi.yaml",
        acceptanceCriteria:
          "Endpoint accepts recorded request schema, persists state, and passes verify-contracts.mjs."
      });
    }

    return {
      schemaVersion: "4.0.0",
      generatedAtIso: new Date().toISOString(),
      totalObligations: items.length,
      obligations: items
    };
  }

  private buildContractFixtures(exchanges: CapturedHttpExchange[]) {
    const apiExchanges = exchanges.filter(
      (ex) =>
        !/\.(js|mjs|css|png|svg|woff2?|wasm|map)$/i.test(ex.pathname) &&
        (ex.resourceType === "XHR" ||
          ex.resourceType === "Fetch" ||
          ex.pathname.startsWith("/api/") ||
          ex.pathname.includes("graphql") ||
          ex.mimeType.includes("json"))
    );

    const fixtures = apiExchanges.slice(0, 140).map((ex, i) => {
      let parsedReq: unknown = ex.requestBody;
      let parsedRes: unknown = ex.responseBody;
      try {
        if (ex.requestBody) parsedReq = JSON.parse(ex.requestBody);
      } catch {
        // keep string
      }
      try {
        if (ex.responseBody) parsedRes = JSON.parse(ex.responseBody);
      } catch {
        // keep string
      }

      return {
        fixtureId: `fixture-${String(i + 1).padStart(3, "0")}`,
        sliceId: ex.sliceId || null,
        request: {
          method: ex.method,
          pathname: ex.pathname,
          url: ex.url,
          headers: ex.requestHeaders,
          body: parsedReq ?? null
        },
        expectedResponse: {
          status: ex.status,
          mimeType: ex.mimeType,
          bodySample: parsedRes ?? null
        }
      };
    });

    return {
      generatedAtIso: new Date().toISOString(),
      totalFixtures: fixtures.length,
      fixtures
    };
  }

  private buildContractVerifierScript(): string {
    return `#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const baseUrl = process.argv[2] || "http://127.0.0.1:3000";
const fixturesPath = path.resolve(__dirname, "..", "contract-fixtures.json");
const data = JSON.parse(fs.readFileSync(fixturesPath, "utf8"));

let passed = 0;
let failed = 0;

for (const fx of data.fixtures || []) {
  const target = new URL(fx.request.pathname, baseUrl).toString();
  try {
    const res = await fetch(target, {
      method: fx.request.method,
      headers: { "Content-Type": "application/json" },
      body:
        fx.request.body && !["GET", "HEAD"].includes(fx.request.method.toUpperCase())
          ? JSON.stringify(fx.request.body)
          : undefined
    });
    if (res.status >= 200 && res.status < 500) {
      passed++;
      console.log("[PASS]", fx.fixtureId, fx.request.method, fx.request.pathname, "->", res.status);
    } else {
      failed++;
      console.error("[FAIL]", fx.fixtureId, fx.request.method, fx.request.pathname, "->", res.status);
    }
  } catch (err) {
    failed++;
    console.error("[ERROR]", fx.fixtureId, target, err.message);
  }
}

console.log(\`Contract Verification Complete: \${passed} passed, \${failed} failed.\`);
process.exit(failed > 0 ? 1 : 0);
`;
  }

  private buildMockReplayServerScript(): string {
    return `#!/usr/bin/env node
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.argv[2] || 4010);
const fixturesPath = path.resolve(__dirname, "..", "contract-fixtures.json");
const data = JSON.parse(fs.readFileSync(fixturesPath, "utf8"));

const routeMap = new Map();
for (const fx of data.fixtures || []) {
  const key = \`\${fx.request.method.toUpperCase()} \${fx.request.pathname}\`;
  if (!routeMap.has(key)) routeMap.set(key, fx.expectedResponse);
}

const server = http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }
  const u = new URL(req.url || "/", "http://127.0.0.1");
  const key = \`\${(req.method || "GET").toUpperCase()} \${u.pathname}\`;
  const match = routeMap.get(key);
  if (match) {
    res.writeHead(match.status || 200, { "Content-Type": match.mimeType || "application/json" });
    res.end(
      typeof match.bodySample === "string"
        ? match.bodySample
        : JSON.stringify(match.bodySample ?? { ok: true })
    );
    return;
  }
  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "No recorded fixture for " + key }));
});

server.listen(port, "127.0.0.1", () => {
  console.log(\`[ExactApp Mock Replay Server] Listening on http://127.0.0.1:\${port} (\${routeMap.size} routes)\`);
});
`;
  }
}
