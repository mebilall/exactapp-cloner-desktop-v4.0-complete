import type {
  CoverageGapReport,
  DetectedPackageInfo,
  DomAndMotionViewSnapshot,
  FeatureSliceRecord
} from "../../shared/types";
import type { UnpackedModuleFile } from "./BundleUnpackerAndAstSlicer";

export interface VisualEditorCanvasBlueprint {
  detectedEditorKind:
    | "visual_dom_builder_with_iframe_canvas"
    | "html5_2d_or_webgl_canvas_studio"
    | "node_graph_workflow_editor"
    | "multi_panel_interactive_workspace";
  isClientHeavyVisualEditor: boolean;
  confidenceScore: number;
  viewportGeometry: {
    width: number;
    height: number;
    panels: Array<{
      region: string;
      selector: string;
      rect: { x: number; y: number; width: number; height: number };
      layoutMode: string;
      discoveredControls: string[];
    }>;
  };
  canvasEngineSpec: {
    isolationModel: "iframe_artboard" | "html5_canvas" | "svg_stage" | "direct_dom_stage";
    iframeArtboards: Array<{
      frameId: string;
      nameOrId: string;
      rect: { x: number; y: number; width: number; height: number };
      nodeCount: number;
      savedSnapshotFile: string;
    }>;
    canvasSurfaces: Array<{
      canvasId: string;
      contextType: string;
      width: number;
      height: number;
    }>;
    responsiveBreakpointsRecommended: Array<{
      id: string;
      label: string;
      widthPx: number;
      mediaQuery: string;
    }>;
    overlayGizmosRequired: string[];
  };
  clientDocumentSceneGraphSchema: {
    rootNodeType: string;
    nodeProperties: Record<string, string>;
    styleCascadeLevels: string[];
    historyTransactionModel: {
      maxStackDepth: number;
      commands: string[];
      shortcuts: string[];
    };
  };
  inspectorStyleGroups: Array<{
    groupName: string;
    cssProperties: string[];
    observedControls: string[];
  }>;
  discoveredEditorCapabilities: string[];
  recordedCanvasInteractionsSummary: Array<{
    sliceSlug: string;
    sliceName: string;
    canvasMutationsCount: number;
    stateDiffsCount: number;
    userEffectsCount: number;
  }>;
}

const EDITOR_CAPABILITY_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: "Responsive Breakpoint Switching (Desktop/Tablet/Mobile)", regex: /\b(breakpoint|mediaQuery|tablet|mobileLandscape|viewportWidth)\b/i },
  { label: "CSS Class & Combo-Class Style Cascade", regex: /\b(comboClass|styleSheet|classSelector|pseudoState|hoverState)\b/i },
  { label: "Flexbox & CSS Grid Layout Visual Controls", regex: /\b(gridTemplateColumns|flexDirection|justifyContent|alignItems|gap)\b/i },
  { label: "Box-Model Margin/Padding Interactive Scrubbing", regex: /\b(marginTop|paddingTop|boxModel|marginBottom|paddingLeft)\b/i },
  { label: "Drag-and-Drop Element Insertion & Tree Reparenting", regex: /\b(dropTarget|dragStart|reparent|insertNode|moveNode)\b/i },
  { label: "Navigator / DOM Hierarchy Layer Tree", regex: /\b(navigator|layerTree|collapseNode|expandAll|breadcrumb)\b/i },
  { label: "Command Stack Undo / Redo History", regex: /\b(undoStack|redoStack|pushHistory|executeCommand|canUndo)\b/i },
  { label: "Inline Rich Text / ContentEditable Canvas Editing", regex: /\b(contentEditable|inlineEdit|selectionRange)\b/i },
  { label: "Reusable Components / Symbols System", regex: /\b(symbolInstance|componentDef|detachInstance|overrideProps)\b/i },
  { label: "Live Preview Mode & Clean HTML/CSS Code Export", regex: /\b(exportHtml|generateCss|previewMode|publishSite)\b/i }
];

export class ClientEditorBlueprintSynthesizer {
  public synthesize(params: {
    appTitle: string;
    baselineView: DomAndMotionViewSnapshot;
    bridgeSnapshot: any;
    coverageGaps: CoverageGapReport;
    detectedPackages: DetectedPackageInfo[];
    slices: FeatureSliceRecord[];
    unpackedModules: UnpackedModuleFile[];
  }): {
    blueprint: VisualEditorCanvasBlueprint;
    architectureMarkdown: string;
  } {
    const panels = params.baselineView.appShellTopology?.panels || [];
    const iframes = params.baselineView.iframeArtboards || [];
    const canvases = params.baselineView.canvasSurfaces || [];
    const hasArtboardIframe = iframes.some((f) => f.isCanvasArtboard || f.nodeCount > 0);
    const hasNodeGraph =
      params.detectedPackages.some((p) => p.category === "node_graph_canvas") ||
      Boolean(params.bridgeSnapshot?.archetypes?.isNodeGraphBuilder);

    let detectedEditorKind: VisualEditorCanvasBlueprint["detectedEditorKind"] =
      "multi_panel_interactive_workspace";
    if (hasArtboardIframe) {
      detectedEditorKind = "visual_dom_builder_with_iframe_canvas";
    } else if (hasNodeGraph) {
      detectedEditorKind = "node_graph_workflow_editor";
    } else if (canvases.length > 0) {
      detectedEditorKind = "html5_2d_or_webgl_canvas_studio";
    }

    const editorConfidence = Math.max(
      params.baselineView.appShellTopology?.editorConfidenceScore ?? 0,
      hasArtboardIframe ? 95 : canvases.length > 0 || hasNodeGraph ? 85 : 60
    );

    const isClientHeavyVisualEditor =
      hasArtboardIframe ||
      canvases.length > 0 ||
      hasNodeGraph ||
      panels.some((p) => p.region === "right_inspector" || p.region === "center_canvas");

    // Scan unpacked code + UI controls for editor capability evidence
    const combinedCodeSample = params.unpackedModules
      .slice(0, 40)
      .map((m) => m.code.slice(0, 35_000))
      .join("\n");
    const allControlLabels = params.coverageGaps.interactiveControls.map((c) => c.label).join(" ");

    const discoveredCapabilities: string[] = [];
    for (const pat of EDITOR_CAPABILITY_PATTERNS) {
      if (pat.regex.test(combinedCodeSample) || pat.regex.test(allControlLabels)) {
        discoveredCapabilities.push(pat.label);
      }
    }
    if (hasArtboardIframe && !discoveredCapabilities.includes("Live Isolated Artboard Iframe Renderer")) {
      discoveredCapabilities.unshift("Live Isolated Artboard Iframe Renderer (1:1 CSS Cascade & Media Queries)");
    }

    const rightControls = panels
      .filter((p) => p.region === "right_inspector")
      .flatMap((p) => p.controlLabels);

    const inspectorStyleGroups: VisualEditorCanvasBlueprint["inspectorStyleGroups"] = [
      {
        groupName: "Selector & Class Cascade",
        cssProperties: ["className", "comboClasses", "pseudoState (:hover, :focus, :active)"],
        observedControls: rightControls.filter((c) => /class|selector|state|inherit/i.test(c))
      },
      {
        groupName: "Layout (Display, Flexbox & CSS Grid)",
        cssProperties: [
          "display",
          "flexDirection",
          "justifyContent",
          "alignItems",
          "flexWrap",
          "gap",
          "gridTemplateColumns",
          "gridTemplateRows"
        ],
        observedControls: rightControls.filter((c) => /layout|flex|grid|display|align|gap/i.test(c))
      },
      {
        groupName: "Spacing (Interactive Margin & Padding Box Model)",
        cssProperties: [
          "marginTop",
          "marginRight",
          "marginBottom",
          "marginLeft",
          "paddingTop",
          "paddingRight",
          "paddingBottom",
          "paddingLeft"
        ],
        observedControls: rightControls.filter((c) => /margin|padding|spacing/i.test(c))
      },
      {
        groupName: "Size & Position",
        cssProperties: [
          "width",
          "height",
          "minWidth",
          "maxWidth",
          "minHeight",
          "overflow",
          "position",
          "top",
          "right",
          "bottom",
          "left",
          "zIndex"
        ],
        observedControls: rightControls.filter((c) => /width|height|size|position|overflow|z-index/i.test(c))
      },
      {
        groupName: "Typography",
        cssProperties: [
          "fontFamily",
          "fontWeight",
          "fontSize",
          "lineHeight",
          "color",
          "textAlign",
          "letterSpacing",
          "textDecoration"
        ],
        observedControls: rightControls.filter((c) => /font|text|color|line|weight|align/i.test(c))
      },
      {
        groupName: "Backgrounds, Borders & Effects",
        cssProperties: [
          "backgroundColor",
          "backgroundImage",
          "borderRadius",
          "borderWidth",
          "borderStyle",
          "borderColor",
          "boxShadow",
          "opacity",
          "transform",
          "transition"
        ],
        observedControls: rightControls.filter((c) => /background|border|radius|shadow|opacity|effect/i.test(c))
      }
    ];

    const observedShortcuts: string[] = Array.isArray(
      params.bridgeSnapshot?.appLogic?.keyboardShortcuts
    )
      ? params.bridgeSnapshot.appLogic.keyboardShortcuts
      : [];

    const blueprint: VisualEditorCanvasBlueprint = {
      detectedEditorKind,
      isClientHeavyVisualEditor,
      confidenceScore: editorConfidence,
      viewportGeometry: {
        width: params.baselineView.viewport.width,
        height: params.baselineView.viewport.height,
        panels: panels.map((p) => ({
          region: p.region,
          selector: p.selector,
          rect: p.rect,
          layoutMode: p.layoutMode,
          discoveredControls: p.controlLabels
        }))
      },
      canvasEngineSpec: {
        isolationModel: hasArtboardIframe
          ? "iframe_artboard"
          : canvases.length > 0
          ? "html5_canvas"
          : hasNodeGraph
          ? "svg_stage"
          : "direct_dom_stage",
        iframeArtboards: iframes.map((f, idx) => ({
          frameId: f.frameId,
          nameOrId: f.nameOrId,
          rect: f.rect,
          nodeCount: f.nodeCount,
          savedSnapshotFile: `02-ui-and-design-system/canvas-iframes/artboard-${idx + 1}-${f.nameOrId.replace(/[^A-Za-z0-9_-]/g, "_")}.html`
        })),
        canvasSurfaces: canvases.map((c) => ({
          canvasId: c.canvasId,
          contextType: c.contextType,
          width: c.width,
          height: c.height
        })),
        responsiveBreakpointsRecommended: [
          { id: "desktop", label: "Desktop (Base)", widthPx: 1280, mediaQuery: "@media all" },
          { id: "tablet", label: "Tablet", widthPx: 768, mediaQuery: "@media (max-width: 991px)" },
          { id: "mobileLandscape", label: "Mobile Landscape", widthPx: 568, mediaQuery: "@media (max-width: 767px)" },
          { id: "mobilePortrait", label: "Mobile Portrait", widthPx: 375, mediaQuery: "@media (max-width: 479px)" }
        ],
        overlayGizmosRequired: [
          "Hover bounding-box outline + element tag/class badge",
          "Selected element crisp outline + top action toolbar (parent, duplicate, delete) + 8-point resize handles",
          "Drag-and-drop insertion indicator line (before / inside / after target container)",
          "Double-click inline rich-text editing cursor inside canvas node",
          "Bottom DOM hierarchy breadcrumb trail (Body > Section > Container > Selected Node)"
        ]
      },
      clientDocumentSceneGraphSchema: {
        rootNodeType: "PageDocumentRoot",
        nodeProperties: {
          id: "string (UUID / shortId)",
          type: "'body' | 'section' | 'container' | 'div' | 'grid' | 'heading' | 'paragraph' | 'button' | 'link' | 'image' | 'input' | 'form' | 'navbar' | 'custom_component'",
          tagName: "string (HTML tag)",
          name: "string (Navigator layer label)",
          classNames: "string[] (reusable CSS classes)",
          attributes: "Record<string, string> (href, src, alt, placeholder, id)",
          textContent: "string | undefined",
          inlineStylesByBreakpoint: "Record<'desktop' | 'tablet' | 'mobileLandscape' | 'mobilePortrait', Record<string, string>>",
          children: "EditorNodeId[]",
          parentId: "EditorNodeId | null",
          locked: "boolean",
          hidden: "boolean"
        },
        styleCascadeLevels: [
          "1. Element tag reset defaults",
          "2. Primary CSS Class rules (`stylesByClassName[cls][breakpoint][pseudoState]`)",
          "3. Combo Class overrides",
          "4. Node-specific inline overrides (when editing without a class)"
        ],
        historyTransactionModel: {
          maxStackDepth: 100,
          commands: [
            "INSERT_NODE",
            "DELETE_NODE",
            "MOVE_REPARENT_NODE",
            "DUPLICATE_SUBTREE",
            "UPDATE_STYLE_PROPERTY",
            "CREATE_OR_ASSIGN_CLASS",
            "UPDATE_TEXT_CONTENT",
            "UPDATE_ELEMENT_ATTRIBUTES",
            "SWITCH_PAGE_OR_BREAKPOINT"
          ],
          shortcuts: Array.from(
            new Set([
              ...observedShortcuts,
              "Ctrl/Meta+Z (Undo)",
              "Ctrl/Meta+Shift+Z (Redo)",
              "Delete / Backspace (Remove Selected Element)",
              "Ctrl/Meta+D (Duplicate Subtree)",
              "Ctrl/Meta+C / Ctrl/Meta+V (Copy & Paste Element Subtree)",
              "Escape (Select Parent Element / Exit Inline Text Edit)",
              "Ctrl/Meta+Shift+P (Toggle Live Preview Mode)"
            ])
          )
        }
      },
      inspectorStyleGroups,
      discoveredEditorCapabilities: discoveredCapabilities,
      recordedCanvasInteractionsSummary: params.slices.map((s) => ({
        sliceSlug: s.slug,
        sliceName: s.name,
        canvasMutationsCount: s.canvasDomMutations.length,
        stateDiffsCount: s.stateDiffs.length,
        userEffectsCount: s.userEffects.length
      }))
    };

    const md = this.buildArchitectureMarkdown(params.appTitle, blueprint);
    return { blueprint, architectureMarkdown: md };
  }

  private buildArchitectureMarkdown(
    appTitle: string,
    bp: VisualEditorCanvasBlueprint
  ): string {
    const panelLines =
      bp.viewportGeometry.panels.length > 0
        ? bp.viewportGeometry.panels
            .map(
              (p) =>
                `- **\`${p.region}\`** (\`${p.selector}\`, \`${p.rect.width}x${p.rect.height}\` at \`(${p.rect.x}, ${p.rect.y})\`, \`${p.layoutMode}\`) — Controls: ${
                  p.discoveredControls.slice(0, 10).join(", ") || "container"
                }`
            )
            .join("\n")
        : "- Multi-panel studio shell (Top Bar + Left Palette/Navigator + Center Canvas + Right Inspector).";

    const artboardLines =
      bp.canvasEngineSpec.iframeArtboards.length > 0
        ? bp.canvasEngineSpec.iframeArtboards
            .map(
              (a) =>
                `- **Iframe Artboard \`${a.nameOrId}\`** (\`${a.rect.width}x${a.rect.height}\`, ${a.nodeCount} live DOM nodes) -> Saved 1:1 HTML at \`${a.savedSnapshotFile}\``
            )
            .join("\n")
        : "- Direct interactive stage / `<canvas>` viewport.";

    return `# Client-Side Visual Editor & Interactive Canvas Architecture Specification

Target Application: **${appTitle || "Captured Visual Studio"}**
Detected Architecture: **\`${bp.detectedEditorKind}\`** (Confidence: **${bp.confidenceScore}%**)

> **CRITICAL REQUIREMENT FOR AI RECONSTRUCTION AGENT:**
> Do **NOT** render a static mockup or non-functional placeholder panels! The core value of this application lives **on the client side** inside its **Interactive Canvas Engine**, **Scene-Graph Store**, **Bidirectional Style/Settings Inspector**, **Drag-and-Drop Add/Navigator Trees**, and **Command Undo/Redo Stack**. Every panel, button, breakpoint toggle, canvas gizmo, and style property control MUST execute real client-side state updates and live-render on the canvas immediately!

---

## 1. Measured Multi-Panel Studio Topology
${panelLines}

## 2. Live Canvas Viewport & Artboard Engine (\`${bp.canvasEngineSpec.isolationModel}\`)
${artboardLines}

### Mandatory Canvas Capabilities to Implement:
1. **Isolated Artboard Rendering & Responsive Viewport Resizing:**
   - Render the user's editable document inside a dedicated **live \`<iframe>\` artboard** (or isolated Shadow/Canvas stage matching \`${bp.canvasEngineSpec.isolationModel}\`) so responsive \`@media\` queries (\`1280px\` Desktop, \`768px\` Tablet, \`568px\` Mobile Landscape, \`375px\` Mobile Portrait) trigger authentically when switching breakpoints in the Top Toolbar, plus smooth zoom (\`25%–200%\`)!
2. **Dynamic CSS Style Sheet Compiler:**
   - Compile \`stylesByClassName\` + per-breakpoint rules + \`:hover\`/\`:focus\` pseudo-states into a live \`<style id="designer-compiled-css">\` tag inside the canvas document in real time (<16ms) whenever any control in the Right Inspector changes!
3. **Interactive Canvas Selection, Hover, Drag-Drop & Inline Text Editing Gizmos:**
${bp.canvasEngineSpec.overlayGizmosRequired.map((g) => `   - ${g}`).join("\n")}

## 3. Client-Side Scene-Graph Store & Undo/Redo Command Stack (Zustand / Immer)
- Persist project pages, normalized element map (\`Record<NodeId, EditorNode>\`), reusable CSS classes (\`Record<ClassName, ResponsiveStyleObject>\`), assets, and CMS/component definitions in **Zustand + IndexedDB** (and sync to backend REST/WebSocket routes if present).
- Wrap all document mutations in an immutable **Transaction History Stack (\`undo()\` / \`redo()\`)** bound to \`Ctrl/Meta+Z\` and \`Ctrl/Meta+Shift+Z\`.
- Pre-populate the initial canvas document from \`02-ui-and-design-system/canvas-iframes/\` (or \`02-ui-and-design-system/baseline-views/\`) so on first load the canvas immediately displays the rich initial site/project ready for editing!

## 4. Bidirectional Right-Side Inspector (Style, Element Settings & Interactions Tabs)
Every input in the Right Inspector must **read** computed/cascaded values from the currently selected canvas node and **write** back to the active CSS class or node style for the active breakpoint:
${bp.inspectorStyleGroups
  .map((g) => `- **${g.groupName}:** \`${g.cssProperties.join("`, `")}\``)
  .join("\n")}

## 5. Left-Side Drawers (Add Elements Palette, Navigator Hierarchy, Pages & Assets)
- **Add Elements Panel (\`+\`):** Draggable & click-to-insert Layout primitives (\`Section\`, \`Container\`, \`Div Block\`, \`Flexbox\`, \`Grid\`, \`Columns\`), Typography (\`Heading\`, \`Paragraph\`, \`Text Link\`, \`Rich Text\`), Media (\`Image\`, \`Video\`), Forms (\`Form Block\`, \`Input\`, \`Button\`), and Prebuilt Sections (\`Navbar\`, \`Hero\`, \`Feature Grid\`, \`Footer\`).
- **Navigator / Layers Tree:** Expandable/collapsible DOM tree with click-to-select, drag-to-reorder/reparent, visibility toggle, and element rename—staying 100% synchronized with canvas selection and bottom breadcrumb bar!
- **Pages & Code Export / Live Preview:** Multi-page switcher + **Live Preview toggle** (hides editor chrome/outlines so links, hover states, and interactions run live) + **Export Code Modal** generating clean, formatted HTML + CSS + React JSX from the live scene graph!
`;
  }
}
