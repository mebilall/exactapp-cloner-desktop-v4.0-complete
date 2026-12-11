import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import type { CapturedScriptAsset, CapturedWasmAsset } from "../../shared/types";
import type { ToolchainStatus } from "../utils/ToolchainDetector";
import { PureWasmInspector } from "./PureWasmInspector";

export interface DecompiledWasmArtifact {
  id: string;
  url: string;
  sha256: string;
  byteLength: number;
  wasmRelativePath: string;
  decompiledRelativePath?: string;
  objdumpRelativePath?: string;
  watRelativePath?: string;
  binaryInspectionRelativePath: string;
  exportsCount: number;
  importsCount: number;
  jsBridgeCallSites: Array<{
    scriptUrl: string;
    snippet: string;
  }>;
}

export class WasmDecompilerBridge {
  private readonly pureInspector = new PureWasmInspector();

  constructor(private readonly toolchain: ToolchainStatus) {}

  public decompileAllWasm(
    wasmAssets: CapturedWasmAsset[],
    scripts: CapturedScriptAsset[],
    wasmOutDir: string
  ): DecompiledWasmArtifact[] {
    if (wasmAssets.length === 0) return [];
    fs.mkdirSync(wasmOutDir, { recursive: true });

    const jsBridges = this.extractJsWasmBridges(scripts);
    const results: DecompiledWasmArtifact[] = [];

    for (const asset of wasmAssets) {
      if (!asset.rawBytesBase64) continue;
      const wasmBuf = Buffer.from(asset.rawBytesBase64, "base64");
      const wasmFile = path.join(wasmOutDir, `${asset.id}.wasm`);
      fs.writeFileSync(wasmFile, wasmBuf);

      const pureReport = this.pureInspector.inspectBuffer(wasmBuf);
      const inspectionJsonName = `${asset.id}.wasm-interface.json`;
      fs.writeFileSync(
        path.join(wasmOutDir, inspectionJsonName),
        JSON.stringify(pureReport, null, 2),
        "utf8"
      );

      const item: DecompiledWasmArtifact = {
        id: asset.id,
        url: asset.url,
        sha256: asset.sha256,
        byteLength: asset.byteLength,
        wasmRelativePath: `${asset.id}.wasm`,
        binaryInspectionRelativePath: inspectionJsonName,
        exportsCount: pureReport.exports.length,
        importsCount: pureReport.imports.length,
        jsBridgeCallSites: jsBridges
      };

      let objdumpHeader = "";
      if (this.toolchain.wasmObjdumpPath) {
        try {
          objdumpHeader = execFileSync(this.toolchain.wasmObjdumpPath, ["-x", wasmFile], {
            encoding: "utf8",
            maxBuffer: 64 * 1024 * 1024,
            timeout: 25000
          });
          const objName = `${asset.id}.objdump.txt`;
          fs.writeFileSync(path.join(wasmOutDir, objName), objdumpHeader, "utf8");
          item.objdumpRelativePath = objName;
        } catch {
          // Use PureWasmInspector fallback below
        }
      }

      if (!item.objdumpRelativePath) {
        const fallbackObjName = `${asset.id}.objdump.txt`;
        objdumpHeader = [
          `WASM Binary Section & Interface Dump (${asset.id})`,
          `Version: ${pureReport.version} | Size: ${pureReport.byteLength} bytes | Defined Functions: ${pureReport.definedFunctionCount}`,
          `Sections: ${pureReport.sections.map((s) => `${s.name}(${s.byteLength}B)`).join(", ")}`,
          `Exports (${pureReport.exports.length}):`,
          ...pureReport.exports.map((e) => `  - [${e.kind}] ${e.name}: ${e.typeSignature || `#${e.index}`}`),
          `Imports (${pureReport.imports.length}):`,
          ...pureReport.imports.map((i) => `  - [${i.kind}] ${i.module}.${i.name}: ${i.typeSignature || ""}`)
        ].join("\n");
        fs.writeFileSync(path.join(wasmOutDir, fallbackObjName), objdumpHeader, "utf8");
        item.objdumpRelativePath = fallbackObjName;
      }

      let foldedWat = pureReport.syntheticWatSummary;
      if (this.toolchain.wasm2watPath) {
        try {
          const rawWat = execFileSync(
            this.toolchain.wasm2watPath,
            ["--enable-all", "--generate-names", "--fold-exprs", wasmFile],
            { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 25000 }
          );
          if (rawWat.trim()) {
            foldedWat =
              rawWat.length > 4_000_000
                ? rawWat.slice(0, 4_000_000) + "\n;; [Truncated at 4 MB]"
                : rawWat;
          }
        } catch {
          // Keep pureReport.syntheticWatSummary
        }
      }

      const watName = `${asset.id}.wat`;
      fs.writeFileSync(path.join(wasmOutDir, watName), foldedWat, "utf8");
      item.watRelativePath = watName;

      const pseudo = this.buildPseudocodeAndBindings(
        asset,
        pureReport.typescriptInterfaceBindings,
        foldedWat,
        objdumpHeader
      );
      const pseudoName = `${asset.id}.pseudocode.ts`;
      fs.writeFileSync(path.join(wasmOutDir, pseudoName), pseudo, "utf8");
      item.decompiledRelativePath = pseudoName;

      results.push(item);
    }

    return results;
  }

  private buildPseudocodeAndBindings(
    asset: CapturedWasmAsset,
    tsInterface: string,
    foldedWat: string,
    objdumpText: string
  ): string {
    const readableBody = foldedWat
      .slice(0, 120_000)
      .replace(/\(i(?:32|64)\.const\s+(-?\d+)\)/g, "$1")
      .replace(/\(f(?:32|64)\.const\s+([^\s)]+)\)/g, "$1")
      .replace(/\(local\.get\s+(\$[A-Za-z0-9_$.-]+|\d+)\)/g, "$1");

    return [
      `// Deterministic WASM Host Contract & Decompiled Summary (ExactApp Cloner Desktop v4.0)`,
      `// Origin URL: ${asset.url}`,
      `// SHA-256: ${asset.sha256} (${asset.byteLength} bytes)`,
      "",
      tsInterface,
      "",
      "/* === Section & Export Dump ===",
      objdumpText.slice(0, 20_000).replace(/\*\//g, "* /"),
      "*/",
      "",
      "/* === Folded WAT / Expression Summary ===",
      readableBody.replace(/\*\//g, "* /"),
      "*/",
      ""
    ].join("\n");
  }

  private extractJsWasmBridges(
    scripts: CapturedScriptAsset[]
  ): Array<{ scriptUrl: string; snippet: string }> {
    const bridges: Array<{ scriptUrl: string; snippet: string }> = [];
    const re = /WebAssembly\.(?:instantiateStreaming|instantiate|compileStreaming|compile)\s*\(/g;

    for (const s of scripts) {
      let match: RegExpExecArray | null;
      re.lastIndex = 0;
      while ((match = re.exec(s.source)) !== null) {
        const start = Math.max(0, match.index - 180);
        const end = Math.min(s.source.length, match.index + 520);
        bridges.push({
          scriptUrl: s.url,
          snippet: s.source.slice(start, end)
        });
        if (bridges.length >= 25) return bridges;
      }
    }
    return bridges;
  }
}
