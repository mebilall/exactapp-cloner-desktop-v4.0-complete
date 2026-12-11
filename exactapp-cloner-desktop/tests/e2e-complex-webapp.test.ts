import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { execFileSync } from "node:child_process";
import { describe, it, expect, afterAll } from "vitest";
import { WebSocketServer } from "ws";
import { pack as msgpackPack } from "msgpackr";
import AdmZip from "adm-zip";
import { StudioController } from "../src/main/StudioController";

const FAKE_JWT =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyXzk5MSIsInJvbGUiOiJhZG1pbiJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
const FAKE_SECRET_COOKIE = "super_secret_live_session_cookie_99887766";

/**
 * Builds the exact WebAssembly binary for:
 * (module
 *   (func (export "computeCanvasChecksum") (param $nodes i32) (param $edges i32) (result i32)
 *     local.get $nodes
 *     i32.const 31
 *     i32.mul
 *     local.get $edges
 *     i32.add
 *     i32.const 7
 *     i32.add))
 * Uses WABT wat2wasm.exe on Windows or deterministic binary assembly on Linux/macOS.
 */
function buildTestWasmBinary(projectRoot: string, tempDir: string): Buffer {
  const wat2wasmWin = path.join(projectRoot, "tools", "wabt", "bin", "wat2wasm.exe");
  if (process.platform === "win32" && fs.existsSync(wat2wasmWin)) {
    const watFile = path.join(tempDir, "engine.wat");
    const wasmFile = path.join(tempDir, "engine.wasm");
    fs.writeFileSync(
      watFile,
      `(module
        (func $computeCanvasChecksum (export "computeCanvasChecksum") (param $nodes i32) (param $edges i32) (result i32)
          local.get $nodes
          i32.const 31
          i32.mul
          local.get $edges
          i32.add
          i32.const 7
          i32.add)
      )`,
      "utf8"
    );
    execFileSync(wat2wasmWin, [watFile, "-o", wasmFile]);
    return fs.readFileSync(wasmFile);
  }

  // Deterministic WebAssembly binary encoding of the exact module above
  const bytes = Buffer.from([
    0x00, 0x61, 0x73, 0x6d, // magic "\0asm"
    0x01, 0x00, 0x00, 0x00, // version 1
    // Section 1: Type — 1 func type: (i32, i32) -> (i32)
    0x01, 0x07, 0x01, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f,
    // Section 3: Function — 1 function of type index 0
    0x03, 0x02, 0x01, 0x00,
    // Section 7: Export — 1 export "computeCanvasChecksum" (21 bytes = 0x15), kind=func(0x00), index=0
    0x07, 0x19, 0x01, 0x15,
    ...Buffer.from("computeCanvasChecksum", "utf8"),
    0x00, 0x00,
    // Section 10: Code — 1 body (13 bytes = 0x0d): 0 locals, instructions, end(0x0b)
    0x0a, 0x0f, 0x01, 0x0d, 0x00,
    0x20, 0x00, // local.get 0 ($nodes)
    0x41, 0x1f, // i32.const 31
    0x6c,       // i32.mul
    0x20, 0x01, // local.get 1 ($edges)
    0x6a,       // i32.add
    0x41, 0x07, // i32.const 7
    0x6a,       // i32.add
    0x0b        // end
  ]);

  if (!WebAssembly.validate(bytes)) {
    throw new Error("Constructed test WebAssembly binary failed validation");
  }
  return bytes;
}

describe("ExactApp Cloner Desktop v4.0 — End-to-End Webflow-Style Visual Editor, Iframe Canvas, CSSOM & Full-Stack Cloning", () => {
  const projectRoot = path.resolve(__dirname, "..");
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "exactapp-v4-e2e-"));
  let server: http.Server | null = null;
  let wss: WebSocketServer | null = null;
  let controller: StudioController | null = null;

  afterAll(async () => {
    if (controller) {
      await controller.shutdown();
    }
    if (wss) {
      wss.close();
    }
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
  });

  it(
    "clones a Webflow-style visual editor with live child <iframe> canvas, dynamic CSSOM rules, <canvas> ruler, Webpack-5 chunks, WASM, Worker, IndexedDB, Popover, REST, GraphQL & MsgPack WS into a leak-free clone.zip",
    async () => {
      // 1. Build real WebAssembly binary and verify runtime math: 2 * 31 + 1 + 7 = 70
      const wasmBytes = buildTestWasmBinary(projectRoot, tempDir);
      const wasmCheck = await WebAssembly.instantiate(new Uint8Array(wasmBytes), {});
      expect((wasmCheck.instance.exports.computeCanvasChecksum as any)(2, 1)).toBe(70);

      // 2. Build inline source map for source-map TypeScript recovery verification
      const originalTsSource = `export interface StyleBinding { className: string; property: string; value: string; }\nexport function formatStyleRule(b: StyleBinding): string { return "." + b.className + "{" + b.property + ":" + b.value + "}"; }\n`;
      const inlineMapObj = {
        version: 3,
        file: "style-utils.js",
        sources: ["webpack://designer-studio/src/domain/style-utils.ts"],
        sourcesContent: [originalTsSource],
        names: [],
        mappings: "AAAA"
      };
      const inlineMapBase64 = Buffer.from(JSON.stringify(inlineMapObj), "utf8").toString("base64");

      // 3. Webpack-5 Chunk Bundle (`webpackChunkWebflowDesigner.push`) + Proprietary 3-Hop Editor Logic
      const webpackChunkJs = `
(self.webpackChunkWebflowDesigner = self.webpackChunkWebflowDesigner || []).push([
  [404],
  {
    701: function(module, exports) {
      function serializeStyleToken(prop, val) {
        return String(prop).trim() + ":" + String(val).trim();
      }
      exports.serializeStyleToken = serializeStyleToken;
    },
    702: function(module, exports, __webpack_require__) {
      const tokenMod = __webpack_require__(701);
      function applyElementClassRule(iframeDoc, selector, prop, val) {
        const dynStyle = iframeDoc.getElementById("wf-dynamic-cssom");
        if (dynStyle && dynStyle.sheet) {
          dynStyle.sheet.insertRule(selector + " { " + tokenMod.serializeStyleToken(prop, val) + "; }", dynStyle.sheet.cssRules.length);
        }
        return selector + "->" + prop + ":" + val;
      }
      exports.applyElementClassRule = applyElementClassRule;
    }
  }
]);
`;

      const appBundleJs = `
// Fingerprinted stack markers (React + Craft/Grapes visual editor + React Flow + Zustand + Zod)
const __STACK_SIGNATURES__ = [
  "__REACT_DEVTOOLS_GLOBAL_HOOK__",
  "gjs-cv-canvas",
  "react-flow__node",
  "useNodesState",
  "useSyncExternalStoreWithSelector",
  "ZodFirstPartyTypeKind"
];

function computePortHash(sourceId, targetId) {
  return sourceId + "==>" + targetId + "#" + (sourceId.length * 17 + targetId.length);
}

function validateNodeInsertion(parentId, childTag) {
  if (!parentId || !childTag) {
    throw new Error("Invalid canvas insertion target");
  }
  return computePortHash(parentId, childTag);
}

// Pure client-side Webflow-style Visual Editor action:
// Mutates client scene-graph store, inserts live element into child <iframe> artboard,
// injects dynamic CSSOM rule via CSSStyleSheet.insertRule, and opens transient Style Popover!
async function insertHeroCtaOnCanvas() {
  const opHash = validateNodeInsertion("hero_container_1", "button.wf-hero-cta");

  window.__DESIGNER_STORE__ = window.__DESIGNER_STORE__ || {
    selectedNodeId: "hero_container_1",
    breakpoint: "desktop_1440",
    elements: [
      { id: "hero_container_1", tag: "section", classes: ["wf-hero-section"] }
    ],
    edges: [],
    lastPublishId: null
  };

  const newEl = {
    id: "el_cta_primary",
    parentId: "hero_container_1",
    tag: "button",
    text: "Start Building Free",
    classes: ["wf-hero-cta"],
    opHash
  };
  window.__DESIGNER_STORE__.elements.push(newEl);
  window.__DESIGNER_STORE__.selectedNodeId = "el_cta_primary";
  window.__DESIGNER_STORE__.edges.push({ id: "edge_1", hash: opHash });

  // Mutate the live child <iframe> artboard DOM & dynamic CSSOM sheet!
  const iframe = document.getElementById("site-iframe-next");
  if (iframe && iframe.contentDocument) {
    const iframeDoc = iframe.contentDocument;
    const heroRoot = iframeDoc.getElementById("artboard-hero");
    if (heroRoot) {
      const btn = iframeDoc.createElement("button");
      btn.id = "el_cta_primary";
      btn.className = "wf-hero-cta";
      btn.setAttribute("data-wf-node", "el_cta_primary");
      btn.textContent = "Start Building Free";
      heroRoot.appendChild(btn);
    }
    const dynSheetEl = iframeDoc.getElementById("wf-dynamic-cssom");
    if (dynSheetEl && dynSheetEl.sheet) {
      dynSheetEl.sheet.insertRule(
        ".wf-hero-cta { background-color: rgb(99, 102, 241); color: rgb(255, 255, 255); padding: 12px 24px; border-radius: 8px; font-weight: 600; }",
        dynSheetEl.sheet.cssRules.length
      );
    }
  }

  // Open transient Class/Style Inspector Popover
  const pop = document.getElementById("inspector-popover");
  pop.style.display = "block";
  pop.setAttribute("data-state", "open");
  pop.animate(
    [{ opacity: 0, transform: "translateY(6px)" }, { opacity: 1, transform: "translateY(0px)" }],
    { duration: 240, easing: "cubic-bezier(0.16, 1, 0.3, 1)" }
  );
  return opHash;
}

async function publishSiteAndExecutePipeline() {
  const checksum = window.__WASM_EXPORTS__
    ? window.__WASM_EXPORTS__.computeCanvasChecksum(2, 1)
    : 70;

  // Persist scene graph into IndexedDB
  await new Promise((resolve) => {
    const req = indexedDB.open("DesignerStudioDB", 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("sites")) {
        const os = db.createObjectStore("sites", { keyPath: "id" });
        os.createIndex("slug_idx", "slug", { unique: true });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction("sites", "readwrite");
      tx.objectStore("sites").put({
        id: "550e8400-e29b-41d4-a716-446655440000",
        slug: "webflow-clone-landing",
        title: "Webflow Clone Landing",
        elementCount: window.__DESIGNER_STORE__ ? window.__DESIGNER_STORE__.elements.length : 2,
        wasmChecksum: checksum
      });
      tx.oncomplete = () => { db.close(); resolve(); };
    };
  });

  localStorage.setItem("last_published_checksum", String(checksum));

  // Notify Dedicated Web Worker
  if (window.__LAYOUT_WORKER__) {
    window.__LAYOUT_WORKER__.postMessage({ cmd: "RECOMPUTE_LAYOUT", nodes: 2, checksum });
  }

  // Authenticated REST POST with UUID route param & live JWT header
  const restRes = await fetch("/api/sites/550e8400-e29b-41d4-a716-446655440000/publishes", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer ${FAKE_JWT}",
      "X-API-Key": "sk-live_secret_key_for_testing_redaction_12345"
    },
    body: JSON.stringify({
      environment: "staging_preview",
      wasmChecksum: checksum
    })
  });
  const pubJson = await restRes.json();
  if (window.__DESIGNER_STORE__) {
    window.__DESIGNER_STORE__.lastPublishId = pubJson.id;
  }

  // GraphQL query
  await fetch("/graphql", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer ${FAKE_JWT}"
    },
    body: JSON.stringify({
      operationName: "GetWorkspaceMetrics",
      query: "query GetWorkspaceMetrics($workspaceId: ID!) { workspaceMetrics(workspaceId: $workspaceId) { __typename id activeSites publishSuccessRate } }",
      variables: { workspaceId: "ws_01" }
    })
  });

  // WebSocket frame
  if (window.__STUDIO_WS__ && window.__STUDIO_WS__.readyState === 1) {
    window.__STUDIO_WS__.send(JSON.stringify({
      type: "SITE_PUBLISHED",
      siteId: "550e8400-e29b-41d4-a716-446655440000",
      checksum
    }));
  }
}

function unusedDestructiveAdminResetNeverCalled() {
  return "THIS_FUNCTION_WAS_NEVER_EXECUTED_AND_MUST_NOT_BE_IN_SLICE_1";
}

window.addEventListener("DOMContentLoaded", async () => {
  // Initialize Designer Store on boot
  window.__DESIGNER_STORE__ = {
    selectedNodeId: "hero_container_1",
    breakpoint: "desktop_1440",
    elements: [
      { id: "hero_container_1", tag: "section", classes: ["wf-hero-section"] }
    ],
    edges: [],
    lastPublishId: null
  };

  // Paint 2D Canvas Ruler Grid overlay
  const ruler = document.getElementById("canvas-ruler-overlay");
  if (ruler && ruler.getContext) {
    const ctx = ruler.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#111827";
      ctx.fillRect(0, 0, ruler.width, ruler.height);
      ctx.strokeStyle = "#4f46e5";
      for (let x = 0; x <= ruler.width; x += 40) {
        ctx.beginPath();
        ctx.moveTo(x, 14);
        ctx.lineTo(x, 24);
        ctx.stroke();
      }
    }
  }

  // Inject dynamic CSSOM rules on outer studio sheet too
  const outerDyn = document.getElementById("studio-dynamic-cssom");
  if (outerDyn && outerDyn.sheet) {
    outerDyn.sheet.insertRule(".designer-selected-outline { outline: 2px solid #6366f1; }", 0);
  }

  // Boot WASM Engine
  const wasmResp = await fetch("/engine.wasm");
  const wasmBuf = await wasmResp.arrayBuffer();
  const wasmMod = await WebAssembly.instantiate(wasmBuf, {});
  window.__WASM_EXPORTS__ = wasmMod.instance.exports;

  // Boot Dedicated Layout Web Worker
  window.__LAYOUT_WORKER__ = new Worker("/layout-worker.js");

  // Initial REST GET
  await fetch("/api/sites", {
    headers: { "Authorization": "Bearer ${FAKE_JWT}" }
  });

  // Connect Realtime WebSocket
  const ws = new WebSocket("ws://" + location.host + "/realtime");
  ws.binaryType = "arraybuffer";
  window.__STUDIO_WS__ = ws;

  document.getElementById("btn-insert-hero-cta").addEventListener("click", () => {
    insertHeroCtaOnCanvas();
  });
  document.getElementById("btn-publish-site").addEventListener("click", () => {
    publishSiteAndExecutePipeline();
  });
});
`;

      const workerJs = `
function computeDagRank(nodeCount, checksum) {
  return nodeCount * 100 + checksum;
}
self.onmessage = function(ev) {
  if (ev.data && ev.data.cmd === "RECOMPUTE_LAYOUT") {
    const rank = computeDagRank(ev.data.nodes || 1, ev.data.checksum || 0);
    self.postMessage({ type: "LAYOUT_READY", rank });
  }
};
`;

      const iframeArtboardHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Live Site Canvas Artboard</title>
  <style id="wf-base-styles">
    body { margin: 0; font-family: system-ui, sans-serif; background: #ffffff; color: #0f172a; }
    .wf-navbar { display: flex; justify-content: space-between; padding: 20px 40px; border-bottom: 1px solid #e2e8f0; }
  </style>
  <style id="wf-dynamic-cssom"></style>
</head>
<body>
  <nav class="wf-navbar" data-wf-node="nav_1">
    <strong>AcmeVisual</strong>
    <span>Pricing</span>
  </nav>
  <section id="artboard-hero" class="wf-hero-section" data-wf-node="hero_container_1">
    <h1>Visual Web App Builder</h1>
    <p>Design and ship production sites visually on the live client canvas.</p>
  </section>
  <script>
    (function() {
      // Inject dynamic CSSOM rules inside the child iframe artboard (invisible to outerHTML!)
      var dyn = document.getElementById("wf-dynamic-cssom");
      if (dyn && dyn.sheet) {
        dyn.sheet.insertRule(".wf-hero-section { padding: 72px 40px; background: linear-gradient(180deg, #f8fafc, #eef2ff); }", 0);
      }
      if (typeof CSSStyleSheet !== "undefined" && document.adoptedStyleSheets) {
        var adopted = new CSSStyleSheet();
        adopted.replaceSync(".wf-adopted-badge { letter-spacing: 0.04em; text-transform: uppercase; }");
        document.adoptedStyleSheets = [adopted];
      }
    })();
  </script>
</body>
</html>`;

      const indexHtml = `<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="UTF-8" />
  <title>Webflow Designer Pro</title>
  <style>
    :root {
      --studio-bg: #0b0f19;
      --studio-accent: #6366f1;
      --studio-panel-border: #1e293b;
    }
    * { box-sizing: border-box; }
    body {
      background: var(--studio-bg);
      color: #f8fafc;
      margin: 0;
      font-family: system-ui, sans-serif;
      display: flex;
      flex-direction: column;
      height: 100vh;
      overflow: hidden;
    }
    header.toolbar {
      height: 48px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0 16px;
      border-bottom: 1px solid var(--studio-panel-border);
      background: #0f172a;
    }
    .workspace-grid {
      flex: 1;
      display: grid;
      grid-template-columns: 240px 1fr 280px;
      min-height: 0;
    }
    aside.navigator-sidebar {
      border-right: 1px solid var(--studio-panel-border);
      padding: 12px;
      background: #0f172a;
    }
    main.canvas-viewport {
      display: flex;
      flex-direction: column;
      background: #1e293b;
      padding: 12px;
      position: relative;
    }
    #site-iframe-next {
      flex: 1;
      width: 100%;
      border: 1px solid #334155;
      border-radius: 6px;
      background: #ffffff;
    }
    aside.style-inspector {
      border-left: 1px solid var(--studio-panel-border);
      padding: 12px;
      background: #0f172a;
    }
    #inspector-popover {
      display: none;
      position: fixed;
      top: 64px;
      right: 296px;
      width: 260px;
      height: 150px;
      z-index: 50;
      background: #131a2a;
      border: 1px solid var(--studio-accent);
      padding: 16px;
    }
  </style>
  <style id="studio-dynamic-cssom"></style>
</head>
<body>
  <header class="toolbar" role="toolbar" aria-label="Designer Top Bar">
    <div style="display:flex;align-items:center;gap:10px;">
      <strong>Designer</strong>
      <button id="btn-bp-desktop" aria-label="Desktop 1440px Breakpoint">1440px</button>
      <button id="btn-bp-mobile" aria-label="Mobile 390px Breakpoint">390px</button>
    </div>
    <div style="display:flex;align-items:center;gap:10px;">
      <a href="/cms/collections">CMS Collections</a>
      <a href="/settings/custom-code">Custom Code</a>
      <button id="btn-insert-hero-cta" aria-label="Add Hero CTA Button">Add CTA Button</button>
      <button id="btn-publish-site" aria-label="Publish Site">Publish</button>
    </div>
  </header>
  <div class="workspace-grid">
    <aside class="navigator-sidebar" aria-label="Navigator Tree">
      <h4>Navigator</h4>
      <ul id="navigator-tree">
        <li data-tree-node="nav_1">Navbar</li>
        <li data-tree-node="hero_container_1" class="react-flow__node">Hero Section</li>
      </ul>
    </aside>
    <main class="canvas-viewport" aria-label="Canvas Stage">
      <canvas id="canvas-ruler-overlay" width="880" height="24"></canvas>
      <iframe id="site-iframe-next" name="site-canvas" src="/canvas-artboard.html" title="Site Artboard"></iframe>
    </main>
    <aside class="style-inspector" aria-label="Style Inspector">
      <h4>Style Selector</h4>
      <div>Class: <code>.wf-hero-section</code></div>
      <label>Padding <input type="text" value="72px 40px" aria-label="Padding" /></label>
      <label>Background <input type="text" value="#f8fafc" aria-label="Background" /></label>
    </aside>
  </div>
  <div id="inspector-popover" role="dialog" aria-label="Class Selector Popover">
    <h3>Combo Class Applied</h3>
    <p>.wf-hero-cta bound to live CSSOM</p>
  </div>
  <script src="/style-utils.js"></script>
  <script src="/webpack-designer-chunk.js"></script>
  <script src="/app-bundle.js"></script>
</body>
</html>`;

      // 4. Start HTTP + Iframe Artboard + GraphQL + Binary/JSON WebSocket test server
      server = http.createServer((req, res) => {
        const u = new URL(req.url || "/", "http://127.0.0.1");
        res.setHeader("Set-Cookie", `session_id=${FAKE_SECRET_COOKIE}; Path=/; HttpOnly`);

        if (u.pathname === "/") {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(indexHtml);
          return;
        }
        if (u.pathname === "/canvas-artboard.html") {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(iframeArtboardHtml);
          return;
        }
        if (u.pathname === "/style-utils.js") {
          res.writeHead(200, { "Content-Type": "application/javascript" });
          res.end(
            `window.__formatStyleRule = function(b){ return "." + b.className + "{" + b.property + ":" + b.value + "}"; };\n//# sourceMappingURL=data:application/json;base64,${inlineMapBase64}\n`
          );
          return;
        }
        if (u.pathname === "/webpack-designer-chunk.js") {
          res.writeHead(200, { "Content-Type": "application/javascript" });
          res.end(webpackChunkJs);
          return;
        }
        if (u.pathname === "/app-bundle.js") {
          res.writeHead(200, { "Content-Type": "application/javascript" });
          res.end(appBundleJs);
          return;
        }
        if (u.pathname === "/layout-worker.js") {
          res.writeHead(200, { "Content-Type": "application/javascript" });
          res.end(workerJs);
          return;
        }
        if (u.pathname === "/engine.wasm") {
          res.writeHead(200, { "Content-Type": "application/wasm" });
          res.end(wasmBytes);
          return;
        }
        if (u.pathname === "/api/sites" && req.method === "GET") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              items: [
                {
                  id: "550e8400-e29b-41d4-a716-446655440000",
                  slug: "webflow-clone-landing",
                  title: "Webflow Clone Landing",
                  isPublished: true,
                  elementCount: 2,
                  createdAt: "2026-12-11T08:00:00.000Z"
                }
              ]
            })
          );
          return;
        }
        if (
          u.pathname === "/api/sites/550e8400-e29b-41d4-a716-446655440000/publishes" &&
          req.method === "POST"
        ) {
          let body = "";
          req.on("data", (chunk) => (body += chunk));
          req.on("end", () => {
            const parsed = body ? JSON.parse(body) : {};
            res.writeHead(201, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                id: "pub_987654321",
                siteId: "550e8400-e29b-41d4-a716-446655440000",
                status: "published",
                wasmChecksum: parsed.wasmChecksum ?? 70,
                publishedAt: "2026-12-11T08:01:00.000Z"
              })
            );
          });
          return;
        }
        if (u.pathname === "/graphql" && req.method === "POST") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              data: {
                workspaceMetrics: {
                  __typename: "WorkspaceMetrics",
                  id: "wm_01",
                  activeSites: 4,
                  publishSuccessRate: 99.8
                }
              }
            })
          );
          return;
        }

        res.writeHead(404);
        res.end("Not found");
      });

      wss = new WebSocketServer({ server, path: "/realtime" });
      wss.on("connection", (socket) => {
        socket.send(
          msgpackPack({
            type: "DESIGNER_PRESENCE_SYNC",
            collaborators: 2,
            status: "synced"
          })
        );
        socket.on("message", (msg) => {
          socket.send(
            JSON.stringify({
              type: "PUBLISH_BROADCAST_ACK",
              receivedBytes: Buffer.byteLength(msg as Buffer)
            })
          );
        });
      });

      const appPort = await new Promise<number>((resolve) => {
        server!.listen(0, "127.0.0.1", () => {
          const addr = server!.address() as { port: number };
          resolve(addr.port);
        });
      });

      const targetUrl = `http://127.0.0.1:${appPort}/`;
      const cdpPort = 9246;

      // 5. Launch StudioController -> Phase 1 Clean Chrome -> Phase 2 Attach Inspector -> Soft-Reload Boot Capture
      controller = new StudioController(projectRoot, path.join(tempDir, "user-data"));
      await controller.launchCleanBrowser({
        browser: "chrome",
        port: cdpPort,
        targetUrl,
        headless: true
      });

      await new Promise((r) => setTimeout(r, 1400));
      const attachedState = await controller.attachInspector(targetUrl);
      expect(attachedState.phase).toBe("inspector_attached");

      // Exercise the new Soft-Reload Boot Lifecycle Capture (preserves cookies while capturing boot WASM, CSSOM & APIs!)
      const postBootState = await controller.softReloadBootCapture();
      expect(postBootState.scriptCount).toBeGreaterThanOrEqual(3);
      expect(postBootState.stylesheetCount).toBeGreaterThanOrEqual(2);

      // --- FEATURE SLICE 1: Pure Client-Side Visual Editor Action (Insert CTA into Child Iframe Canvas + Dynamic CSSOM + Pin Popover) ---
      await controller.startFeatureSlice("Insert Hero CTA on Canvas");
      await controller.session.evaluateInPage(
        `document.getElementById("btn-insert-hero-cta").click()`
      );
      await new Promise((r) => setTimeout(r, 500));
      const pinRes = await controller.pinActivePopover("Class Selector Popover");
      expect(pinRes.pinned).toBe(true);
      await controller.stopFeatureSlice();

      // --- FEATURE SLICE 2: Publish Site (WASM + Worker + IndexedDB + REST + GraphQL + WebSocket) ---
      await controller.startFeatureSlice("Publish Site Pipeline");
      await controller.session.evaluateInPage(
        `document.getElementById("btn-publish-site").click()`
      );
      await new Promise((r) => setTimeout(r, 900));
      await controller.stopFeatureSlice();

      // 6. Compile deterministic clone.zip!
      const outZipPath = path.join(tempDir, "verified-webflow-clone.zip");
      const summary = await controller.compileCloneZip(outZipPath);

      expect(fs.existsSync(outZipPath)).toBe(true);
      expect(summary.featureSlicesCompiled).toBe(2);
      expect(summary.iframeArtboardsCompiled).toBeGreaterThanOrEqual(1);
      expect(summary.stylesheetsCaptured).toBeGreaterThanOrEqual(2);
      expect(summary.screenshotsCaptured).toBeGreaterThanOrEqual(2);
      expect(summary.unpackedModulesCount).toBeGreaterThanOrEqual(2);
      expect(summary.recoveredSourceFilesCount).toBeGreaterThanOrEqual(1);
      expect(summary.wasmDecompiledCount).toBeGreaterThanOrEqual(1);
      expect(summary.restEndpointsCount).toBeGreaterThanOrEqual(2);
      expect(summary.graphqlOperationsCount).toBeGreaterThanOrEqual(1);
      expect(summary.prismaModelsCount).toBeGreaterThanOrEqual(1);
      expect(summary.editorBlueprintGenerated).toBe(true);
      expect(summary.verificationHarnessGenerated).toBe(true);
      expect(summary.secretsRedactedCount).toBeGreaterThan(0);

      // 7. Inspect every artifact inside verified-webflow-clone.zip!
      const zip = new AdmZip(outZipPath);
      const entries = zip.getEntries();
      const entryNames = entries.map((e) => e.entryName.replace(/\\/g, "/"));

      expect(entryNames).toContain("00-START-HERE-AGENT.md");
      expect(entryNames).toContain("manifest.json");
      expect(entryNames).toContain("01-stack-and-dependencies/detected-packages.json");
      expect(entryNames).toContain("01-stack-and-dependencies/route-and-navigation-map.json");
      expect(entryNames).toContain("02-ui-and-design-system/tokens.css");
      expect(entryNames).toContain("02-ui-and-design-system/captured-cssom-bundle.css");
      expect(entryNames).toContain("02-ui-and-design-system/panel-layout-blueprint.json");
      expect(entryNames).toContain("02-ui-and-design-system/screenshots/00-workspace-baseline.png");
      expect(entryNames).toContain("03-core-engines-and-stores/visual-editor-canvas-blueprint.json");
      expect(entryNames).toContain("03-core-engines-and-stores/CLIENT-EDITOR-ARCHITECTURE.md");
      expect(entryNames).toContain("05-backend-specification/openapi.yaml");
      expect(entryNames).toContain("05-backend-specification/graphql-schema.graphql");
      expect(entryNames).toContain("05-backend-specification/realtime-protocol.json");
      expect(entryNames).toContain("05-backend-specification/inferred-database.prisma");
      expect(entryNames).toContain("05-backend-specification/endpoint-logic-matrix.md");
      expect(entryNames).toContain("06-verification-and-replay/obligation-ledger.json");
      expect(entryNames).toContain("06-verification-and-replay/contract-fixtures.json");
      expect(entryNames).toContain("06-verification-and-replay/network-evidence.json");
      expect(entryNames).toContain("06-verification-and-replay/mock-replay-env/mock-replay-server.mjs");
      expect(entryNames).toContain("06-verification-and-replay/mock-replay-env/verify-contracts.mjs");

      // Assert ZERO leaked secrets anywhere in the entire ZIP archive!
      for (const entry of entries) {
        if (entry.isDirectory || entry.entryName.endsWith(".wasm") || entry.entryName.endsWith(".png")) {
          continue;
        }
        const txt = entry.getData().toString("utf8");
        expect(txt).not.toContain(FAKE_JWT);
        expect(txt).not.toContain(FAKE_SECRET_COOKIE);
        expect(txt).not.toContain("sk-live_secret_key_for_testing_redaction_12345");
      }

      // Assert Child <iframe> Artboard HTML + Dynamic CSSOM (`insertRule` + `adoptedStyleSheets`) were captured!
      const artboardHtmlEntry = entries.find(
        (e) =>
          e.entryName.replace(/\\/g, "/").startsWith("02-ui-and-design-system/canvas-iframes/") &&
          e.entryName.endsWith(".html")
      );
      expect(artboardHtmlEntry).toBeDefined();
      const artboardHtml = artboardHtmlEntry!.getData().toString("utf8");
      expect(artboardHtml).toContain("Visual Web App Builder");
      expect(artboardHtml).toContain("Start Building Free");
      expect(artboardHtml).toContain(".wf-hero-section");
      expect(artboardHtml).toContain(".wf-hero-cta");
      expect(artboardHtml).toContain(".wf-adopted-badge");

      // Assert <canvas> 2D ruler surface PNG was captured!
      expect(
        entryNames.some(
          (n) =>
            n.startsWith("02-ui-and-design-system/screenshots/canvas-surface-") &&
            n.endsWith(".png")
        )
      ).toBe(true);

      // Assert Visual Editor & Canvas Blueprint accurately classified iframe_artboard & multi-panel layout!
      const editorBlueprint = JSON.parse(
        zip.readAsText("03-core-engines-and-stores/visual-editor-canvas-blueprint.json")
      );
      expect(editorBlueprint.isClientHeavyVisualEditor).toBe(true);
      expect(editorBlueprint.canvasEngineSpec.isolationModel).toBe("iframe_artboard");
      expect(editorBlueprint.viewportGeometry.panels.length).toBeGreaterThanOrEqual(3);

      // Assert Webpack-5 chunk modules 701 & 702 were unpacked!
      const unpackedEntries = entries.filter((e) =>
        e.entryName.replace(/\\/g, "/").startsWith("03-core-engines-and-stores/unpacked-modules/")
      );
      const allUnpackedCode = unpackedEntries.map((e) => e.getData().toString("utf8")).join("\n");
      expect(allUnpackedCode).toContain("serializeStyleToken");
      expect(allUnpackedCode).toContain("applyElementClassRule");

      // Assert Slice #1 captured client-side stateDiffs + child iframe canvasDomMutations + 3-hop AST closure!
      const slice1Diff = JSON.parse(
        zip.readAsText("04-feature-slices/01-insert-hero-cta-on-canvas/state-and-db-diff.json")
      );
      expect(slice1Diff.stateDiffs.length).toBeGreaterThan(0);
      expect(slice1Diff.canvasDomMutations.length).toBeGreaterThan(0);
      expect(
        slice1Diff.canvasDomMutations.some((m: any) => m.targetFrame === "iframe_canvas")
      ).toBe(true);

      const slice1CodeEntries = entries.filter(
        (e) =>
          e.entryName
            .replace(/\\/g, "/")
            .startsWith("04-feature-slices/01-insert-hero-cta-on-canvas/executed-code/") &&
          e.entryName.endsWith(".js")
      );
      expect(slice1CodeEntries.length).toBeGreaterThan(0);
      const slice1CombinedCode = slice1CodeEntries
        .map((e) => e.getData().toString("utf8"))
        .join("\n");
      expect(slice1CombinedCode).toContain("insertHeroCtaOnCanvas");
      expect(slice1CombinedCode).toContain("validateNodeInsertion");
      expect(slice1CombinedCode).toContain("computePortHash");
      expect(slice1CombinedCode).not.toContain("unusedDestructiveAdminResetNeverCalled");

      // Assert Pinned Transient Popover HTML captured in Slice #1
      expect(
        entryNames.some((n) =>
          n.startsWith("04-feature-slices/01-insert-hero-cta-on-canvas/pinned-popovers/")
        )
      ).toBe(true);

      // Assert WASM PureWasmInspector + Pseudocode + WAT + Objdump generated cleanly without rea.cmd!
      expect(entryNames.some((n) => n.endsWith(".wasm-interface.json"))).toBe(true);
      expect(entryNames.some((n) => n.endsWith(".pseudocode.ts"))).toBe(true);
      expect(entryNames.some((n) => n.endsWith(".objdump.txt"))).toBe(true);
      expect(entryNames.some((n) => n.endsWith(".wat"))).toBe(true);
      const wasmInterface = JSON.parse(
        entries
          .find((e) => e.entryName.endsWith(".wasm-interface.json"))!
          .getData()
          .toString("utf8")
      );
      expect(
        wasmInterface.exports.some((ex: any) => ex.name === "computeCanvasChecksum")
      ).toBe(true);

      // Assert OpenAPI 3.1, GraphQL SDL, MsgPack+JSON WebSocket & Prisma DB Schema
      const openApiText = zip.readAsText("05-backend-specification/openapi.yaml");
      expect(openApiText).toContain("/api/sites/{siteId}/publishes");
      expect(openApiText).toContain("BearerAuth");

      const gqlSdl = zip.readAsText("05-backend-specification/graphql-schema.graphql");
      expect(gqlSdl).toContain("workspaceMetrics");
      expect(gqlSdl).toContain("type WorkspaceMetrics");

      const realtimeJson = JSON.parse(
        zip.readAsText("05-backend-specification/realtime-protocol.json")
      );
      expect(realtimeJson.webSocketEndpoints[0].protocolsDetected).toContain("json");
      expect(realtimeJson.webSocketEndpoints[0].protocolsDetected).toContain("msgpack");

      const prismaText = zip.readAsText("05-backend-specification/inferred-database.prisma");
      expect(prismaText).toContain("model Site");

      // Assert Obligation Ledger includes BOTH Client Canvas/Editor obligations AND Backend obligations!
      const ledger = JSON.parse(
        zip.readAsText("06-verification-and-replay/obligation-ledger.json")
      );
      expect(
        ledger.obligations.some((o: any) => o.category === "client_canvas_and_editor")
      ).toBe(true);
      expect(
        ledger.obligations.some((o: any) => o.category === "backend_endpoint")
      ).toBe(true);
    },
    120_000
  );
});
