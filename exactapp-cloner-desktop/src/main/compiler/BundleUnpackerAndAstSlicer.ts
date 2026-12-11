import path from "node:path";
import * as babelParser from "@babel/parser";
import _traverse from "@babel/traverse";
import _generate from "@babel/generator";
import type {
  CapturedScriptAsset,
  FeatureSliceRecord,
  SourceMapRecoveredFile,
  V8FunctionCoverageDelta
} from "../../shared/types";
import { VendorFingerprinter } from "./VendorFingerprinter";

const traverse: typeof _traverse =
  typeof (_traverse as any).default === "function" ? (_traverse as any).default : _traverse;
const generate: typeof _generate =
  typeof (_generate as any).default === "function" ? (_generate as any).default : _generate;

export interface UnpackedModuleFile {
  moduleId: string;
  originScriptUrl: string;
  relativePath: string;
  code: string;
}

export interface SlicedFeatureCodeFile {
  relativePath: string;
  originScriptUrl: string;
  targetType: string;
  matchedFunctions: string[];
  includedDependencies: string[];
  code: string;
}

interface ExtractedWebpackModule {
  modId: string;
  start: number;
  end: number;
  node: any;
  code: string;
  requiredModIds: string[];
}

export class BundleUnpackerAndAstSlicer {
  private readonly fingerprinter = new VendorFingerprinter();

  /**
   * 1. Recover 100% original TypeScript/React/JS source files wherever a source map includes sourcesContent.
   */
  public recoverSourceMaps(scripts: CapturedScriptAsset[]): SourceMapRecoveredFile[] {
    const recovered: SourceMapRecoveredFile[] = [];
    const seenPaths = new Set<string>();

    for (const script of scripts) {
      if (!script.rawSourceMapJson) continue;
      try {
        const map = JSON.parse(script.rawSourceMapJson);
        const sources: string[] = Array.isArray(map.sources) ? map.sources : [];
        const contents: Array<string | null> = Array.isArray(map.sourcesContent)
          ? map.sourcesContent
          : [];

        for (let i = 0; i < sources.length; i++) {
          const srcPath = String(sources[i] || "");
          const content = contents[i];
          if (!srcPath || typeof content !== "string" || !content.trim()) continue;
          if (srcPath.includes("node_modules/")) continue;

          const normalized = srcPath
            .replace(/^webpack:\/\/[^/]*\//, "")
            .replace(/^vite:\/\/[^/]*\//, "")
            .replace(/^(\.\.\/)+/, "")
            .replace(/^[A-Za-z]:[\\/]/, "")
            .replace(/[^A-Za-z0-9._/-]/g, "_");

          if (!normalized || seenPaths.has(normalized)) continue;
          seenPaths.add(normalized);

          recovered.push({
            originalPath: normalized,
            bundleUrl: script.url,
            content,
            byteLength: Buffer.byteLength(content, "utf8")
          });
        }
      } catch {
        // Malformed source map
      }
    }

    return recovered;
  }

  /**
   * 2. Unpack Webpack 4/5 / Rspack / Vite / Rollup bundles up to 32 MB into clean ES modules!
   *    Uses custom Webpack 5 `webpackChunk.push([[ids], { modId: fn }])` AST extraction first,
   *    then @wakaru/unpacker + @wakaru/unminify, filtering vendor modules at the sub-module level.
   */
  public async unpackAndUnminifyAppScripts(
    scripts: CapturedScriptAsset[]
  ): Promise<UnpackedModuleFile[]> {
    const output: UnpackedModuleFile[] = [];
    let wakaruUnpack:
      | ((code: string) => { modules: Array<{ id: string | number; code: string }> })
      | null = null;
    let wakaruUnminify: ((code: string) => Promise<{ code: string }>) | null = null;

    try {
      const unpackerMod: any = await import("@wakaru/unpacker");
      wakaruUnpack = unpackerMod.unpack || unpackerMod.default?.unpack || null;
    } catch {
      wakaruUnpack = null;
    }

    try {
      const unminifyMod: any = await import("@wakaru/unminify");
      if (typeof unminifyMod.runDefaultTransformationRules === "function") {
        wakaruUnminify = async (src: string) => {
          const res = await unminifyMod.runDefaultTransformationRules({
            path: "module.js",
            source: src
          });
          return { code: res?.code || src };
        };
      }
    } catch {
      wakaruUnminify = null;
    }

    let scriptCounter = 0;
    for (const script of scripts) {
      if (this.fingerprinter.isPureVendorChunk(script)) continue;
      // Support large monolithic visual editor bundles up to 32 MB (e.g. Webflow Designer / Figma chunks)
      if (script.byteLength > 32_000_000) continue;

      scriptCounter++;
      const baseSlug = this.scriptUrlSlug(script.url, scriptCounter);
      let modulesExtracted = false;

      // Strategy A: Built-in Webpack 5 / Rspack multi-chunk push AST extractor
      const wpModules = this.extractWebpackChunkModules(script.source);
      if (wpModules.length > 1) {
        modulesExtracted = true;
        let kept = 0;
        for (const wm of wpModules) {
          if (this.fingerprinter.isPureVendorModuleCode(wm.code)) continue;
          kept++;
          if (kept > 240) break;
          const pretty = await this.prettyAndUnminify(wm.code, wakaruUnminify);
          const safeId = wm.modId.replace(/[^A-Za-z0-9_-]/g, "_");
          output.push({
            moduleId: `${baseSlug}_${safeId}`,
            originScriptUrl: script.url,
            relativePath: `${baseSlug}/mod-${safeId}.js`,
            code: `// Webpack Module ID: ${wm.modId} | Imports: ${
              wm.requiredModIds.join(", ") || "none"
            }\n${pretty}`
          });
        }
      }

      // Strategy B: Wakaru unpacker fallback
      if (!modulesExtracted && wakaruUnpack && script.byteLength >= 400 && script.byteLength <= 8_000_000) {
        try {
          const unpacked = wakaruUnpack(script.source);
          if (unpacked && Array.isArray(unpacked.modules) && unpacked.modules.length > 1) {
            modulesExtracted = true;
            let kept = 0;
            for (const mod of unpacked.modules) {
              if (this.fingerprinter.isPureVendorModuleCode(mod.code)) continue;
              kept++;
              if (kept > 200) break;
              const modId = String(mod.id).replace(/[^A-Za-z0-9_-]/g, "_");
              const pretty = await this.prettyAndUnminify(mod.code, wakaruUnminify);
              output.push({
                moduleId: `${baseSlug}_${modId}`,
                originScriptUrl: script.url,
                relativePath: `${baseSlug}/mod-${modId}.js`,
                code: pretty
              });
            }
          }
        } catch {
          modulesExtracted = false;
        }
      }

      // Strategy C: Standalone ESM / IIFE script
      if (!modulesExtracted) {
        const boundedSource =
          script.source.length > 1_500_000 ? script.source.slice(0, 1_500_000) : script.source;
        const pretty = await this.prettyAndUnminify(boundedSource, wakaruUnminify);
        output.push({
          moduleId: baseSlug,
          originScriptUrl: script.url,
          relativePath: `${baseSlug}.js`,
          code: pretty
        });
      }
    }

    return output;
  }

  /**
   * Extracts individual modules from Webpack 5 / Rspack `(self.webpackChunk... = ...).push([[ids], { modId: fn }])`
   * or classic `({ modId: fn })` module maps!
   */
  public extractWebpackChunkModules(source: string): ExtractedWebpackModule[] {
    if (
      !source.includes("webpackChunk") &&
      !source.includes("__webpack_require__") &&
      !source.includes("webpackJsonp")
    ) {
      return [];
    }

    let ast: any;
    try {
      ast = babelParser.parse(source, {
        sourceType: "unambiguous",
        errorRecovery: true,
        plugins: ["jsx", "typescript"]
      });
    } catch {
      return [];
    }

    const modules: ExtractedWebpackModule[] = [];
    const seenModIds = new Set<string>();

    traverse(ast, {
      ObjectExpression(pathRef: any) {
        const props = pathRef.node.properties || [];
        if (props.length < 2) return;

        // Check if majority of properties look like `{ [id]: (e, t, n) => { ... } }`
        let fnPropCount = 0;
        for (const p of props.slice(0, 12)) {
          if (
            p.type === "ObjectProperty" &&
            (p.value?.type === "ArrowFunctionExpression" || p.value?.type === "FunctionExpression")
          ) {
            fnPropCount++;
          } else if (p.type === "ObjectMethod") {
            fnPropCount++;
          }
        }
        if (fnPropCount < Math.min(2, props.length)) return;

        // Confirm parent is a CallExpression (e.g. `.push(...)` or IIFE invocation)
        const parent = pathRef.parentPath;
        if (!parent || (!parent.isArrayExpression() && !parent.isCallExpression())) return;

        for (const prop of props) {
          let modId = "";
          let fnNode: any = null;

          if (prop.type === "ObjectProperty") {
            modId = String(prop.key?.value ?? prop.key?.name ?? "");
            fnNode = prop.value;
          } else if (prop.type === "ObjectMethod") {
            modId = String(prop.key?.value ?? prop.key?.name ?? "");
            fnNode = prop;
          }

          if (
            !modId ||
            seenModIds.has(modId) ||
            !fnNode ||
            typeof fnNode.start !== "number" ||
            typeof fnNode.end !== "number"
          ) {
            continue;
          }
          seenModIds.add(modId);

          const rawSlice = source.slice(fnNode.start, fnNode.end);
          // Identify 3rd param name (`__webpack_require__` or minified `n`) to detect cross-module imports `n(1234)`
          const reqParamName =
            fnNode.params && fnNode.params[2]?.type === "Identifier"
              ? fnNode.params[2].name
              : "__webpack_require__";
          const escapedReq = reqParamName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const reqRe = new RegExp(`\\b${escapedReq}\\(\\s*([0-9]+|"[^"]+"|'[^']+')\\s*\\)`, "g");
          const requiredModIds: string[] = [];
          let m: RegExpExecArray | null;
          while ((m = reqRe.exec(rawSlice)) !== null) {
            const targetId = m[1].replace(/^['"]|['"]$/g, "");
            if (targetId && !requiredModIds.includes(targetId)) {
              requiredModIds.push(targetId);
            }
          }

          modules.push({
            modId,
            start: fnNode.start,
            end: fnNode.end,
            node: fnNode,
            code: rawSlice,
            requiredModIds
          });
        }
      }
    });

    return modules;
  }

  /**
   * 3. Exact V8 Byte-Range -> Babel AST 3-Hop Closure Feature Slicer!
   *    Supports Top-Level ESM, Webpack 5 Cross-Module 3-Hop `require(id)` Closures, AND Inner IIFE 3-Hop Closures!
   */
  public async sliceExecutedCodeForFeature(
    slice: FeatureSliceRecord,
    scripts: CapturedScriptAsset[]
  ): Promise<SlicedFeatureCodeFile[]> {
    const byScript = new Map<string, V8FunctionCoverageDelta[]>();
    for (const delta of slice.coverageDeltas) {
      const list = byScript.get(delta.scriptId) || [];
      list.push(delta);
      byScript.set(delta.scriptId, list);
    }

    const scriptById = new Map<string, CapturedScriptAsset>();
    const scriptByUrl = new Map<string, CapturedScriptAsset>();
    for (const s of scripts) {
      scriptById.set(s.scriptId, s);
      if (s.url) scriptByUrl.set(s.url, s);
    }

    let wakaruUnminify: ((code: string) => Promise<{ code: string }>) | null = null;
    try {
      const unminifyMod: any = await import("@wakaru/unminify");
      if (typeof unminifyMod.runDefaultTransformationRules === "function") {
        wakaruUnminify = async (src: string) => {
          const res = await unminifyMod.runDefaultTransformationRules({
            path: "slice.js",
            source: src
          });
          return { code: res?.code || src };
        };
      }
    } catch {
      wakaruUnminify = null;
    }

    const slicedFiles: SlicedFeatureCodeFile[] = [];
    let fileIdx = 0;

    for (const [scriptId, deltas] of byScript.entries()) {
      const sampleUrl = deltas[0]?.url || "";
      const script = scriptById.get(scriptId) || scriptByUrl.get(sampleUrl);
      if (!script) continue;
      if (this.fingerprinter.isPureVendorChunk(script)) continue;

      fileIdx++;
      const extracted = this.extractAstSliceWith3HopClosures(script, deltas);
      if (!extracted || !extracted.code.trim()) continue;

      const cleanCode = await this.prettyAndUnminify(extracted.code, wakaruUnminify);
      const slug = this.scriptUrlSlug(script.url, fileIdx);
      const prefix =
        script.targetType === "worker"
          ? `worker-${slug}`
          : script.targetType === "iframe"
          ? `canvas-iframe-${slug}`
          : slug;

      slicedFiles.push({
        relativePath: `${prefix}.slice.js`,
        originScriptUrl: script.url,
        targetType: script.targetType,
        matchedFunctions: extracted.matchedFunctions,
        includedDependencies: extracted.includedDependencies,
        code: [
          `// Feature Slice: ${slice.name}`,
          `// Origin Script: ${script.url} (${script.targetType})`,
          `// Executed Functions (${extracted.matchedFunctions.length}): ${
            extracted.matchedFunctions.join(", ") || "(top-level)"
          }`,
          `// 3-Hop Closure Helpers (${extracted.includedDependencies.length}): ${
            extracted.includedDependencies.join(", ") || "none"
          }`,
          "",
          cleanCode
        ].join("\n")
      });
    }

    return slicedFiles;
  }

  private extractAstSliceWith3HopClosures(
    script: CapturedScriptAsset,
    deltas: V8FunctionCoverageDelta[]
  ): {
    code: string;
    matchedFunctions: string[];
    includedDependencies: string[];
  } | null {
    const coveredSpans: Array<{ start: number; end: number; fnName: string }> = [];
    for (const d of deltas) {
      for (const r of d.ranges) {
        if (r.startOffset === 0 && r.endOffset >= script.source.length - 5 && deltas.length > 1) {
          continue;
        }
        coveredSpans.push({
          start: r.startOffset,
          end: r.endOffset,
          fnName: d.functionName
        });
      }
    }

    if (coveredSpans.length === 0 && deltas.length > 0) {
      coveredSpans.push({
        start: 0,
        end: Math.min(script.source.length, 40_000),
        fnName: deltas[0].functionName || "(module)"
      });
    }

    // Check if script is a Webpack 5 / Rspack multi-module chunk first!
    const wpModules = this.extractWebpackChunkModules(script.source);
    if (wpModules.length > 1) {
      const modMap = new Map<string, ExtractedWebpackModule>();
      for (const m of wpModules) modMap.set(m.modId, m);

      const seedModIds = new Set<string>();
      const matchedFns = new Set<string>();

      for (const span of coveredSpans) {
        for (const wm of wpModules) {
          const overlaps = Math.max(wm.start, span.start) < Math.min(wm.end, span.end);
          if (overlaps && !this.fingerprinter.isPureVendorModuleCode(wm.code)) {
            seedModIds.add(wm.modId);
            matchedFns.add(
              span.fnName && span.fnName !== "(anonymous)"
                ? `${span.fnName} (mod:${wm.modId})`
                : `webpack_mod_${wm.modId}`
            );
          }
        }
      }

      if (seedModIds.size > 0) {
        // Walk up to 3 hops of cross-module `__webpack_require__(id)` dependencies!
        const selectedModIds = new Set<string>(seedModIds);
        const depModIds = new Set<string>();
        let frontier = Array.from(seedModIds);

        for (let hop = 0; hop < 3; hop++) {
          const nextFrontier: string[] = [];
          for (const id of frontier) {
            const mod = modMap.get(id);
            if (!mod) continue;
            for (const reqId of mod.requiredModIds) {
              const targetMod = modMap.get(reqId);
              if (
                targetMod &&
                !selectedModIds.has(reqId) &&
                !this.fingerprinter.isPureVendorModuleCode(targetMod.code)
              ) {
                selectedModIds.add(reqId);
                depModIds.add(`mod_${reqId}`);
                nextFrontier.push(reqId);
              }
            }
          }
          frontier = nextFrontier;
          if (frontier.length === 0 || selectedModIds.size >= 35) break;
        }

        const blocks = Array.from(selectedModIds)
          .slice(0, 35)
          .map((id) => {
            const m = modMap.get(id)!;
            return `// --- Webpack Module [${id}] ---\nconst __module_${id.replace(
              /[^A-Za-z0-9_]/g,
              "_"
            )} = ${m.code};`;
          });

        return {
          code: blocks.join("\n\n"),
          matchedFunctions: Array.from(matchedFns),
          includedDependencies: Array.from(depModIds)
        };
      }
    }

    let ast: any;
    try {
      ast = babelParser.parse(script.source, {
        sourceType: "unambiguous",
        errorRecovery: true,
        plugins: ["jsx", "typescript", "decorators-legacy", "importAttributes"]
      });
    } catch {
      const snippets = coveredSpans
        .slice(0, 20)
        .map((s) =>
          script.source.slice(Math.max(0, s.start), Math.min(script.source.length, s.end))
        );
      return {
        code: snippets.join("\n\n// ---\n\n"),
        matchedFunctions: deltas.map((d) => d.functionName).filter(Boolean),
        includedDependencies: []
      };
    }

    const bodyNodes: any[] = ast.program?.body || [];
    // If a single top-level IIFE wraps the bundle, slice statements inside the IIFE body with full 3-hop closures!
    if (
      bodyNodes.length <= 3 &&
      bodyNodes.some((n) => (n.end ?? 0) - (n.start ?? 0) > 60_000)
    ) {
      return this.extractInnerFunctionsWith3HopClosures(ast, coveredSpans);
    }

    return this.sliceStatementListWith3HopClosures(bodyNodes, ast, coveredSpans);
  }

  private sliceStatementListWith3HopClosures(
    stmtNodes: any[],
    astRoot: any,
    coveredSpans: Array<{ start: number; end: number; fnName: string }>
  ): {
    code: string;
    matchedFunctions: string[];
    includedDependencies: string[];
  } | null {
    interface Unit {
      index: number;
      node: any;
      start: number;
      end: number;
      declaredNames: string[];
      referencedNames: Set<string>;
      isImport: boolean;
    }

    const units: Unit[] = [];
    const nameToUnitIndex = new Map<string, number>();

    stmtNodes.forEach((stmt: any, idx: number) => {
      const start = typeof stmt.start === "number" ? stmt.start : 0;
      const end = typeof stmt.end === "number" ? stmt.end : 0;
      const declaredNames: string[] = [];
      const referencedNames = new Set<string>();
      const isImport = stmt.type === "ImportDeclaration";

      if (stmt.type === "FunctionDeclaration" || stmt.type === "ClassDeclaration") {
        if (stmt.id?.name) declaredNames.push(stmt.id.name);
      } else if (stmt.type === "VariableDeclaration") {
        for (const decl of stmt.declarations || []) {
          if (decl.id?.type === "Identifier") {
            declaredNames.push(decl.id.name);
          }
        }
      } else if (
        (stmt.type === "ExportNamedDeclaration" || stmt.type === "ExportDefaultDeclaration") &&
        stmt.declaration
      ) {
        const d = stmt.declaration;
        if ((d.type === "FunctionDeclaration" || d.type === "ClassDeclaration") && d.id?.name) {
          declaredNames.push(d.id.name);
        } else if (d.type === "VariableDeclaration") {
          for (const v of d.declarations || []) {
            if (v.id?.type === "Identifier") declaredNames.push(v.id.name);
          }
        }
      } else if (isImport) {
        for (const spec of stmt.specifiers || []) {
          if (spec.local?.name) declaredNames.push(spec.local.name);
        }
      }

      for (const n of declaredNames) {
        if (!nameToUnitIndex.has(n)) {
          nameToUnitIndex.set(n, idx);
        }
      }

      units.push({
        index: idx,
        node: stmt,
        start,
        end,
        declaredNames,
        referencedNames,
        isImport
      });
    });

    const nodeToUnit = new Map<any, Unit>();
    for (const u of units) nodeToUnit.set(u.node, u);

    traverse(astRoot, {
      Identifier(pathRef: any) {
        if (!pathRef.isReferencedIdentifier()) return;
        let cur = pathRef;
        while (cur) {
          const matchedUnit = nodeToUnit.get(cur.node);
          if (matchedUnit && pathRef.node?.name) {
            matchedUnit.referencedNames.add(pathRef.node.name);
            break;
          }
          cur = cur.parentPath;
        }
      }
    });

    const seedIndices = new Set<number>();
    const matchedFunctions = new Set<string>();

    for (const span of coveredSpans) {
      for (const u of units) {
        if (u.isImport) continue;
        const overlaps = Math.max(u.start, span.start) < Math.min(u.end, span.end);
        if (overlaps) {
          seedIndices.add(u.index);
          if (span.fnName && span.fnName !== "(anonymous)") {
            matchedFunctions.add(span.fnName);
          } else if (u.declaredNames[0]) {
            matchedFunctions.add(u.declaredNames[0]);
          }
        }
      }
    }

    if (seedIndices.size === 0) {
      return this.extractInnerFunctionsWith3HopClosures(astRoot, coveredSpans);
    }

    const selectedIndices = new Set<number>(seedIndices);
    const includedDeps = new Set<string>();
    let frontier = Array.from(seedIndices);

    for (let hop = 0; hop < 3; hop++) {
      const nextFrontier: number[] = [];
      for (const uIdx of frontier) {
        const unit = units[uIdx];
        if (!unit) continue;
        for (const refName of unit.referencedNames) {
          const targetIdx = nameToUnitIndex.get(refName);
          if (targetIdx !== undefined && !selectedIndices.has(targetIdx)) {
            selectedIndices.add(targetIdx);
            nextFrontier.push(targetIdx);
            if (!units[targetIdx].isImport) {
              includedDeps.add(refName);
            }
          }
        }
      }
      frontier = nextFrontier;
      if (frontier.length === 0) break;
    }

    const orderedNodes = Array.from(selectedIndices)
      .sort((a, b) => a - b)
      .map((i) => units[i].node);

    const slicedProgram = {
      type: "Program",
      sourceType: "module",
      body: orderedNodes,
      directives: []
    };

    const generated = generate(slicedProgram as any, {
      comments: true,
      compact: false,
      concise: false
    });

    return {
      code: generated.code,
      matchedFunctions: Array.from(matchedFunctions),
      includedDependencies: Array.from(includedDeps)
    };
  }

  /**
   * Slices inner functions inside IIFE / UMD wrappers AND resolves 3-hop helper declarations inside that scope!
   */
  private extractInnerFunctionsWith3HopClosures(
    ast: any,
    coveredSpans: Array<{ start: number; end: number; fnName: string }>
  ): {
    code: string;
    matchedFunctions: string[];
    includedDependencies: string[];
  } | null {
    interface NamedDecl {
      name: string;
      node: any;
      start: number;
      end: number;
      refs: Set<string>;
    }

    const declByName = new Map<string, NamedDecl>();
    const allDecls: NamedDecl[] = [];

    traverse(ast, {
      FunctionDeclaration(pathRef: any) {
        const n = pathRef.node;
        if (!n.id?.name || typeof n.start !== "number" || typeof n.end !== "number") return;
        if (n.end - n.start > 120_000) return;
        const refs = new Set<string>();
        pathRef.traverse({
          Identifier(idPath: any) {
            if (idPath.isReferencedIdentifier() && idPath.node?.name) {
              refs.add(idPath.node.name);
            }
          }
        });
        const entry: NamedDecl = { name: n.id.name, node: n, start: n.start, end: n.end, refs };
        allDecls.push(entry);
        if (!declByName.has(entry.name)) declByName.set(entry.name, entry);
      },
      VariableDeclaration(pathRef: any) {
        const vNode = pathRef.node;
        if (typeof vNode.start !== "number" || typeof vNode.end !== "number") return;
        if (vNode.end - vNode.start > 120_000) return;
        for (const d of vNode.declarations || []) {
          if (d.id?.type === "Identifier" && d.init) {
            const refs = new Set<string>();
            pathRef.traverse({
              Identifier(idPath: any) {
                if (idPath.isReferencedIdentifier() && idPath.node?.name) {
                  refs.add(idPath.node.name);
                }
              }
            });
            const entry: NamedDecl = {
              name: d.id.name,
              node: vNode,
              start: vNode.start,
              end: vNode.end,
              refs
            };
            allDecls.push(entry);
            if (!declByName.has(entry.name)) declByName.set(entry.name, entry);
          }
        }
      }
    });

    const seedDecls = new Set<NamedDecl>();
    const matched = new Set<string>();

    for (const span of coveredSpans) {
      for (const decl of allDecls) {
        if (
          (Math.abs(decl.start - span.start) <= 24 && Math.abs(decl.end - span.end) <= 24) ||
          (span.start >= decl.start && span.end <= decl.end && decl.end - decl.start < 65_000)
        ) {
          seedDecls.add(decl);
          matched.add(span.fnName && span.fnName !== "(anonymous)" ? span.fnName : decl.name);
        }
      }
    }

    if (seedDecls.size === 0) return null;

    // 3-hop closure walk across inner IIFE declarations!
    const selected = new Set<NamedDecl>(seedDecls);
    const includedDeps = new Set<string>();
    let frontier = Array.from(seedDecls);

    for (let hop = 0; hop < 3; hop++) {
      const nextFrontier: NamedDecl[] = [];
      for (const item of frontier) {
        for (const refName of item.refs) {
          const target = declByName.get(refName);
          if (target && !selected.has(target)) {
            selected.add(target);
            includedDeps.add(target.name);
            nextFrontier.push(target);
          }
        }
      }
      frontier = nextFrontier;
      if (frontier.length === 0 || selected.size >= 55) break;
    }

    const seenStarts = new Set<number>();
    const ordered = Array.from(selected)
      .sort((a, b) => a.start - b.start)
      .filter((d) => {
        if (seenStarts.has(d.start)) return false;
        seenStarts.add(d.start);
        return true;
      });

    const pieces = ordered.slice(0, 55).map((d) => {
      try {
        return generate(d.node, { comments: true, compact: false }).code;
      } catch {
        return "";
      }
    });

    return {
      code: pieces.filter(Boolean).join("\n\n"),
      matchedFunctions: Array.from(matched),
      includedDependencies: Array.from(includedDeps)
    };
  }

  private async prettyAndUnminify(
    code: string,
    wakaruUnminify: ((src: string) => Promise<{ code: string }>) | null
  ): Promise<string> {
    if (!code.trim()) return code;
    if (wakaruUnminify && code.length < 350_000) {
      try {
        const res = await wakaruUnminify(code);
        if (res.code && res.code.trim()) {
          return res.code;
        }
      } catch {
        // Fallback to Babel pretty-printer
      }
    }

    try {
      const parsed = babelParser.parse(code, {
        sourceType: "unambiguous",
        errorRecovery: true,
        plugins: ["jsx", "typescript"]
      });
      return generate(parsed as any, { comments: true, compact: false }).code;
    } catch {
      return code;
    }
  }

  private scriptUrlSlug(url: string, fallbackIndex: number): string {
    try {
      const parsed = new URL(url);
      const base = path.posix.basename(parsed.pathname).replace(/\.(m?js|tsx?)$/i, "");
      const clean = base.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 48);
      return clean || `bundle-${fallbackIndex}`;
    } catch {
      return `bundle-${fallbackIndex}`;
    }
  }
}
