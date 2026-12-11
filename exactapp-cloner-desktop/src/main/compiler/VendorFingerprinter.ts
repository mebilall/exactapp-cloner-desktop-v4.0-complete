import type { CapturedScriptAsset, DetectedPackageInfo } from "../../shared/types";

interface SignatureRule {
  name: string;
  category: DetectedPackageInfo["category"];
  urlPatterns?: RegExp[];
  codePatterns: RegExp[];
}

const SIGNATURE_RULES: SignatureRule[] = [
  // Frameworks
  {
    name: "react",
    category: "framework",
    urlPatterns: [/\/react(?:-dom)?(?:\.production|\.development|-client)?\.m?js/i],
    codePatterns: [
      /__REACT_DEVTOOLS_GLOBAL_HOOK__/,
      /react\.element/,
      /react\.transitional\.element/,
      /createFiberFromTypeAndProps/
    ]
  },
  {
    name: "next",
    category: "framework",
    urlPatterns: [/\/_next\/static\//i],
    codePatterns: [/__NEXT_DATA__/, /next\/router/, /__NEXT_P/]
  },
  {
    name: "vue",
    category: "framework",
    urlPatterns: [/\/vue(?:\.runtime|\.esm)?\.m?js/i],
    codePatterns: [/__VUE_DEVTOOLS_GLOBAL_HOOK__/, /__v_isRef/, /defineComponent/]
  },
  {
    name: "svelte",
    category: "framework",
    codePatterns: [/__svelte/, /SvelteComponent/, /\$\$invalidate/]
  },

  // Visual Website & DOM Canvas Editors
  {
    name: "grapesjs",
    category: "visual_dom_editor",
    urlPatterns: [/grapes(?:\.min)?\.js/i],
    codePatterns: [/gjs-cv-canvas/, /DomComponents/, /StyleManager/]
  },
  {
    name: "@craftjs/core",
    category: "visual_dom_editor",
    urlPatterns: [/craftjs/i],
    codePatterns: [/useNode\(/, /useEditor\(/, /ROOT_NODE/]
  },
  {
    name: "@measured/puck",
    category: "visual_dom_editor",
    codePatterns: [/Puck/, /DropZone/, /renderDropZone/]
  },
  {
    name: "@dnd-kit/core",
    category: "visual_dom_editor",
    urlPatterns: [/dnd-kit/i],
    codePatterns: [/DndContext/, /useDraggable/, /useDroppable/, /DragOverlay/]
  },

  // Node-Graph & Visual Workflow Builders
  {
    name: "@xyflow/react",
    category: "node_graph_canvas",
    urlPatterns: [/xyflow|reactflow/i],
    codePatterns: [
      /react-flow__node/,
      /react-flow__edge/,
      /react-flow__handle/,
      /useNodesState/,
      /addEdge/
    ]
  },
  {
    name: "rete",
    category: "node_graph_canvas",
    codePatterns: [/rete-connection-path/, /NodeEditor/, /ClassicPreset/]
  },
  {
    name: "litegraph.js",
    category: "node_graph_canvas",
    codePatterns: [/LGraphCanvas/, /LGraphNode/, /LiteGraph/]
  },
  {
    name: "jointjs",
    category: "node_graph_canvas",
    codePatterns: [/joint\.dia\.Graph/, /joint\.dia\.Paper/]
  },

  // Rich Text & Block Editors
  {
    name: "@tiptap/core",
    category: "rich_text_editor",
    urlPatterns: [/tiptap/i],
    codePatterns: [/tiptap/, /ProseMirror-focused/, /Extension\.create\(/]
  },
  {
    name: "prosemirror-view",
    category: "rich_text_editor",
    urlPatterns: [/prosemirror/i],
    codePatterns: [/ProseMirror/, /EditorState\.create/, /NodeSelection/]
  },
  {
    name: "lexical",
    category: "rich_text_editor",
    urlPatterns: [/lexical/i],
    codePatterns: [/__lexicalEditor/, /\$getRoot/, /createEditor\(/]
  },
  {
    name: "slate",
    category: "rich_text_editor",
    urlPatterns: [/slate/i],
    codePatterns: [/data-slate-editor/, /data-slate-node/, /Transforms\.insertNodes/]
  },
  {
    name: "quill",
    category: "rich_text_editor",
    codePatterns: [/ql-editor/, /ql-container/, /Quill\.register/]
  },

  // Code Editors
  {
    name: "monaco-editor",
    category: "code_editor",
    urlPatterns: [/monaco-editor|vs\/editor/i],
    codePatterns: [/monaco-editor/, /monaco\.languages\.register/, /vs\/editor\/editor\.main/]
  },
  {
    name: "@codemirror/view",
    category: "code_editor",
    urlPatterns: [/codemirror/i],
    codePatterns: [/cm-editor/, /cm-content/, /cm-gutters/, /EditorView\.theme/]
  },
  {
    name: "ace-builds",
    category: "code_editor",
    codePatterns: [/ace_editor/, /ace_text-input/, /ace\.edit\(/]
  },

  // 2D / 3D Canvas & Vector Graphics Engines
  {
    name: "konva",
    category: "graphics_2d_3d",
    urlPatterns: [/konva/i],
    codePatterns: [/konvajs-content/, /Konva\.Stage/, /Konva\.Layer/]
  },
  {
    name: "fabric",
    category: "graphics_2d_3d",
    urlPatterns: [/fabric/i],
    codePatterns: [/upper-canvas/, /lower-canvas/, /fabric\.Canvas/, /fabric\.Object/]
  },
  {
    name: "pixi.js",
    category: "graphics_2d_3d",
    urlPatterns: [/pixi/i],
    codePatterns: [/PIXI\.Application/, /pixi\.js/, /WebGLRenderer/]
  },
  {
    name: "three",
    category: "graphics_2d_3d",
    urlPatterns: [/three(?:\.module|\.min)?\.js/i],
    codePatterns: [/THREE\.WebGLRenderer/, /PerspectiveCamera/, /BufferGeometry/, /__THREE__/]
  },
  {
    name: "tldraw",
    category: "graphics_2d_3d",
    urlPatterns: [/tldraw/i],
    codePatterns: [/tl-canvas/, /tl-container/, /TLSyncClient/]
  },
  {
    name: "@excalidraw/excalidraw",
    category: "graphics_2d_3d",
    codePatterns: [/excalidraw__canvas/, /ExcalidrawElement/]
  },

  // Realtime & Local-First CRDTs
  {
    name: "yjs",
    category: "realtime_crdt",
    urlPatterns: [/yjs|y-websocket/i],
    codePatterns: [/Y\.Doc/, /__YJS__/, /y-protocols/, /applyUpdateV2/, /YText/]
  },
  {
    name: "@automerge/automerge",
    category: "realtime_crdt",
    codePatterns: [/automerge/, /Automerge\.init/, /loadIncremental/]
  },
  {
    name: "socket.io-client",
    category: "realtime_crdt",
    urlPatterns: [/socket\.io/i],
    codePatterns: [/\/socket\.io\/\?EIO=/, /engine\.io/]
  },
  {
    name: "@liveblocks/client",
    category: "realtime_crdt",
    codePatterns: [/liveblocks\.io/, /createRoomContext/]
  },

  // State Management & State Machines
  {
    name: "zustand",
    category: "state_management",
    urlPatterns: [/zustand/i],
    codePatterns: [
      /useSyncExternalStoreWithSelector/,
      /zustand\/middleware/,
      /persist\(.*set\s*,\s*get/
    ]
  },
  {
    name: "@reduxjs/toolkit",
    category: "state_management",
    urlPatterns: [/redux/i],
    codePatterns: [/__REDUX_DEVTOOLS_EXTENSION__/, /@@redux\/INIT/, /createSlice/]
  },
  {
    name: "mobx",
    category: "state_management",
    codePatterns: [/__mobxGlobals/, /makeAutoObservable/]
  },
  {
    name: "xstate",
    category: "state_management",
    urlPatterns: [/xstate/i],
    codePatterns: [/xstate\.init/, /createMachine\(/, /@@xstate/]
  },
  {
    name: "immer",
    category: "state_management",
    codePatterns: [/\[Immer\]/, /Symbol\.for\(["']immer-state["']\)/]
  },

  // Validation & Schema
  {
    name: "zod",
    category: "validation_schema",
    urlPatterns: [/zod/i],
    codePatterns: [/ZodError/, /ZodFirstPartyTypeKind/, /invalid_type_error/, /safeParseAsync/]
  },
  {
    name: "yup",
    category: "validation_schema",
    codePatterns: [/ValidationError/, /__isYupSchema__/]
  },

  // Data Fetching & Grids
  {
    name: "@tanstack/react-query",
    category: "data_fetching",
    urlPatterns: [/react-query|tanstack/i],
    codePatterns: [/QueryClientProvider/, /useInfiniteQuery/, /invalidateQueries/]
  },
  {
    name: "ag-grid-community",
    category: "ui_primitives",
    codePatterns: [/ag-root-wrapper/, /ag-header-cell/, /agGrid/]
  },

  // Motion & UI Primitives
  {
    name: "framer-motion",
    category: "motion_animation",
    urlPatterns: [/framer-motion/i],
    codePatterns: [/framerAppearId/, /AnimatePresence/, /useMotionValue/]
  },
  {
    name: "gsap",
    category: "motion_animation",
    urlPatterns: [/gsap/i],
    codePatterns: [/GreenSock/, /gsap\.timeline/, /ScrollTrigger/]
  },
  {
    name: "@radix-ui/react-primitive",
    category: "ui_primitives",
    urlPatterns: [/radix-ui/i],
    codePatterns: [/data-radix-popper-content-wrapper/, /data-radix-collection-item/, /radix-/]
  }
];

/**
 * IMPORTANT: Never classify mixed application chunks (e.g. `designer.js`, `main.js`, `app.js`)
 * as pure vendor merely because esbuild/terser hoisted `@license React` to the file header!
 * Only standalone third-party vendor chunk URLs are pure vendor at the whole-file level.
 */
const STANDALONE_VENDOR_URL_RE =
  /(?:\/node_modules\/|\/vendor[s]?[-./]|chunk-vendors|\/polyfills[-./]|\/react(?:-dom)?\.production\.min\.js|\/monaco-editor\/|\/three\.min\.js|cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com)/i;

const MODULE_LEVEL_VENDOR_SIGNATURE_RE =
  /(?:__REACT_DEVTOOLS_GLOBAL_HOOK__|createFiberFromTypeAndProps|react\.transitional\.element|ZodFirstPartyTypeKind|Symbol\.for\(["']immer-state["']\)|data-radix-popper-content-wrapper)/;

export class VendorFingerprinter {
  public detectPackages(scripts: CapturedScriptAsset[]): DetectedPackageInfo[] {
    const found = new Map<string, DetectedPackageInfo>();

    for (const rule of SIGNATURE_RULES) {
      const evidence: string[] = [];

      for (const script of scripts) {
        if (rule.urlPatterns) {
          for (const up of rule.urlPatterns) {
            if (up.test(script.url)) {
              evidence.push(`Bundle URL match: ${script.url}`);
              break;
            }
          }
        }

        // Scan head, middle, and tail windows up to 3 MB so large monolithic bundles are fully fingerprinted
        const windows: string[] = [];
        if (script.source.length <= 2_500_000) {
          windows.push(script.source);
        } else {
          const mid = Math.floor(script.source.length / 2);
          windows.push(
            script.source.slice(0, 1_000_000),
            script.source.slice(mid, mid + 1_000_000),
            script.source.slice(-1_000_000)
          );
        }

        for (const sample of windows) {
          for (const cp of rule.codePatterns) {
            if (cp.test(sample)) {
              evidence.push(`AST/Symbol signature ${cp.source} in ${this.shortName(script.url)}`);
              break;
            }
          }
          if (evidence.length >= 4) break;
        }

        if (evidence.length >= 4) break;
      }

      if (evidence.length > 0) {
        found.set(rule.name, {
          name: rule.name,
          category: rule.category,
          confidence: evidence.length >= 2 ? "high" : "medium",
          evidence: Array.from(new Set(evidence)).slice(0, 4)
        });
      }
    }

    return Array.from(found.values()).sort((a, b) => a.category.localeCompare(b.category));
  }

  public isPureVendorChunk(script: CapturedScriptAsset): boolean {
    return STANDALONE_VENDOR_URL_RE.test(script.url);
  }

  public isPureVendorModuleCode(code: string): boolean {
    if (code.length > 180_000 && MODULE_LEVEL_VENDOR_SIGNATURE_RE.test(code.slice(0, 40_000))) {
      return true;
    }
    if (/@license React\b/i.test(code.slice(0, 600)) && code.length < 150_000) {
      return true;
    }
    return false;
  }

  private shortName(url: string): string {
    try {
      const u = new URL(url);
      return u.pathname.split("/").pop() || u.pathname;
    } catch {
      return url.slice(-48);
    }
  }
}
