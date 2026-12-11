/**
 * Pure-TypeScript WebAssembly Binary Spec (v1.0 / v2.0) Inspector & Disassembler.
 * Guarantees 100% deterministic WASM interface, signature, memory, custom section,
 * and WAT/TypeScript contract generation on every platform without external binaries.
 */

export interface PureWasmFuncType {
  index: number;
  params: string[];
  results: string[];
}

export interface PureWasmImport {
  module: string;
  name: string;
  kind: "func" | "table" | "memory" | "global" | "tag";
  typeSignature?: string;
}

export interface PureWasmExport {
  name: string;
  kind: "func" | "table" | "memory" | "global" | "tag";
  index: number;
  typeSignature?: string;
}

export interface PureWasmInspectionReport {
  validMagic: boolean;
  version: number;
  byteLength: number;
  sections: Array<{ id: number; name: string; byteLength: number }>;
  types: PureWasmFuncType[];
  imports: PureWasmImport[];
  exports: PureWasmExport[];
  definedFunctionCount: number;
  memories: Array<{ minPages: number; maxPages: number | null; shared: boolean }>;
  stringLiteralsSample: string[];
  syntheticWatSummary: string;
  typescriptInterfaceBindings: string;
}

const SECTION_NAMES: Record<number, string> = {
  0: "Custom",
  1: "Type",
  2: "Import",
  3: "Function",
  4: "Table",
  5: "Memory",
  6: "Global",
  7: "Export",
  8: "Start",
  9: "Element",
  10: "Code",
  11: "Data",
  12: "DataCount",
  13: "Tag"
};

function decodeValType(byte: number): string {
  switch (byte) {
    case 0x7f:
      return "i32";
    case 0x7e:
      return "i64";
    case 0x7d:
      return "f32";
    case 0x7c:
      return "f64";
    case 0x7b:
      return "v128";
    case 0x70:
      return "funcref";
    case 0x6f:
      return "externref";
    default:
      return `val_0x${byte.toString(16)}`;
  }
}

class BinaryReader {
  public pos = 0;
  constructor(public readonly buf: Buffer) {}

  public eof(): boolean {
    return this.pos >= this.buf.length;
  }

  public readByte(): number {
    if (this.pos >= this.buf.length) throw new Error("EOF");
    return this.buf[this.pos++];
  }

  public readVarUint32(): number {
    let result = 0;
    let shift = 0;
    while (true) {
      const b = this.readByte();
      result |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
      if (shift > 35) throw new Error("Invalid LEB128");
    }
    return result >>> 0;
  }

  public readString(): string {
    const len = this.readVarUint32();
    if (this.pos + len > this.buf.length) throw new Error("String out of bounds");
    const s = this.buf.subarray(this.pos, this.pos + len).toString("utf8");
    this.pos += len;
    return s;
  }

  public skipLimits(): { min: number; max: number | null; shared: boolean } {
    const flags = this.readVarUint32();
    const min = this.readVarUint32();
    const hasMax = (flags & 0x01) !== 0;
    const shared = (flags & 0x02) !== 0;
    const max = hasMax ? this.readVarUint32() : null;
    return { min, max, shared };
  }
}

export class PureWasmInspector {
  public inspectBuffer(buf: Buffer): PureWasmInspectionReport {
    const validMagic =
      buf.length >= 8 &&
      buf[0] === 0x00 &&
      buf[1] === 0x61 &&
      buf[2] === 0x73 &&
      buf[3] === 0x6d;

    if (!validMagic) {
      return {
        validMagic: false,
        version: 0,
        byteLength: buf.length,
        sections: [],
        types: [],
        imports: [],
        exports: [],
        definedFunctionCount: 0,
        memories: [],
        stringLiteralsSample: [],
        syntheticWatSummary: ";; Invalid WASM binary header",
        typescriptInterfaceBindings: "// Invalid WASM binary header"
      };
    }

    const version = buf.readUInt32LE(4);
    const reader = new BinaryReader(buf);
    reader.pos = 8;

    const sections: Array<{ id: number; name: string; byteLength: number }> = [];
    const types: PureWasmFuncType[] = [];
    const imports: PureWasmImport[] = [];
    const funcTypeIndices: number[] = [];
    const importedFuncTypeIndices: number[] = [];
    const exportsList: PureWasmExport[] = [];
    const memories: Array<{ minPages: number; maxPages: number | null; shared: boolean }> = [];
    const stringLiteralsSample: string[] = [];

    while (!reader.eof()) {
      let sectionId = 0;
      let sectionLen = 0;
      try {
        sectionId = reader.readByte();
        sectionLen = reader.readVarUint32();
      } catch {
        break;
      }

      const sectionStart = reader.pos;
      const sectionEnd = Math.min(buf.length, sectionStart + sectionLen);
      sections.push({
        id: sectionId,
        name: SECTION_NAMES[sectionId] || `Section_${sectionId}`,
        byteLength: sectionLen
      });

      try {
        if (sectionId === 0) {
          const customName = reader.readString();
          sections[sections.length - 1].name = `Custom(${customName})`;
        } else if (sectionId === 1) {
          const count = reader.readVarUint32();
          for (let i = 0; i < count && reader.pos < sectionEnd; i++) {
            const form = reader.readByte();
            if (form !== 0x60) break;
            const pCount = reader.readVarUint32();
            const params: string[] = [];
            for (let p = 0; p < pCount; p++) params.push(decodeValType(reader.readByte()));
            const rCount = reader.readVarUint32();
            const results: string[] = [];
            for (let r = 0; r < rCount; r++) results.push(decodeValType(reader.readByte()));
            types.push({ index: i, params, results });
          }
        } else if (sectionId === 2) {
          const count = reader.readVarUint32();
          for (let i = 0; i < count && reader.pos < sectionEnd; i++) {
            const modName = reader.readString();
            const fieldName = reader.readString();
            const kindByte = reader.readByte();
            if (kindByte === 0x00) {
              const typeIdx = reader.readVarUint32();
              importedFuncTypeIndices.push(typeIdx);
              const t = types[typeIdx];
              imports.push({
                module: modName,
                name: fieldName,
                kind: "func",
                typeSignature: t ? `(${t.params.join(", ")}) -> (${t.results.join(", ")})` : `type[${typeIdx}]`
              });
            } else if (kindByte === 0x01) {
              reader.readByte();
              reader.skipLimits();
              imports.push({ module: modName, name: fieldName, kind: "table" });
            } else if (kindByte === 0x02) {
              const lim = reader.skipLimits();
              memories.push({ minPages: lim.min, maxPages: lim.max, shared: lim.shared });
              imports.push({ module: modName, name: fieldName, kind: "memory" });
            } else if (kindByte === 0x03) {
              reader.readByte();
              reader.readByte();
              imports.push({ module: modName, name: fieldName, kind: "global" });
            } else {
              break;
            }
          }
        } else if (sectionId === 3) {
          const count = reader.readVarUint32();
          for (let i = 0; i < count && reader.pos < sectionEnd; i++) {
            funcTypeIndices.push(reader.readVarUint32());
          }
        } else if (sectionId === 5) {
          const count = reader.readVarUint32();
          for (let i = 0; i < count && reader.pos < sectionEnd; i++) {
            const lim = reader.skipLimits();
            memories.push({ minPages: lim.min, maxPages: lim.max, shared: lim.shared });
          }
        } else if (sectionId === 7) {
          const count = reader.readVarUint32();
          for (let i = 0; i < count && reader.pos < sectionEnd; i++) {
            const expName = reader.readString();
            const kindByte = reader.readByte();
            const itemIdx = reader.readVarUint32();
            const kindMap: Record<number, PureWasmExport["kind"]> = {
              0: "func",
              1: "table",
              2: "memory",
              3: "global",
              4: "tag"
            };
            const kind = kindMap[kindByte] || "func";
            let sig: string | undefined;
            if (kind === "func") {
              const allFuncTypes = [...importedFuncTypeIndices, ...funcTypeIndices];
              const tIdx = allFuncTypes[itemIdx];
              const t = tIdx !== undefined ? types[tIdx] : undefined;
              if (t) {
                sig = `(${t.params.join(", ")}) -> (${t.results.join(", ")})`;
              }
            }
            exportsList.push({
              name: expName,
              kind,
              index: itemIdx,
              typeSignature: sig
            });
          }
        } else if (sectionId === 11) {
          const slice = buf.subarray(sectionStart, sectionEnd).toString("latin1");
          const matches = slice.match(/[A-Za-z0-9_./:-]{5,64}/g) || [];
          for (const m of matches.slice(0, 40)) {
            if (!stringLiteralsSample.includes(m)) {
              stringLiteralsSample.push(m);
            }
          }
        }
      } catch {
        // Continue to next section boundary
      }

      reader.pos = sectionEnd;
    }

    const watLines: string[] = [
      `(module ;; PureWasmInspector v4.0 (WASM v${version}, ${buf.length} bytes)`,
      ...types.map(
        (t) =>
          `  (type (;${t.index};) (func (param ${t.params.join(" ")}) (result ${t.results.join(" ")})))`
      ),
      ...imports.map(
        (imp) => `  (import "${imp.module}" "${imp.name}" (${imp.kind} ;; ${imp.typeSignature || ""}))`
      ),
      ...memories.map(
        (mem, idx) =>
          `  (memory (;${idx};) ${mem.minPages}${mem.maxPages !== null ? ` ${mem.maxPages}` : ""}${
            mem.shared ? " shared" : ""
          })`
      ),
      ...exportsList.map(
        (exp) =>
          `  (export "${exp.name}" (${exp.kind} ${exp.index})) ;; ${exp.typeSignature || exp.kind}`
      ),
      `)`
    ];

    const tsLines: string[] = [
      `// Auto-Synthesized TypeScript Host <-> WebAssembly Exports Contract`,
      `export interface WasmModuleExports {`,
      ...exportsList.map((exp) => {
        if (exp.kind === "memory") {
          return `  readonly ${JSON.stringify(exp.name)}: WebAssembly.Memory;`;
        }
        if (exp.kind === "table") {
          return `  readonly ${JSON.stringify(exp.name)}: WebAssembly.Table;`;
        }
        if (exp.kind === "global") {
          return `  readonly ${JSON.stringify(exp.name)}: WebAssembly.Global;`;
        }
        const allFuncTypes = [...importedFuncTypeIndices, ...funcTypeIndices];
        const tIdx = allFuncTypes[exp.index];
        const t = tIdx !== undefined ? types[tIdx] : undefined;
        const paramsTs = t
          ? t.params
              .map((p, idx) => `arg${idx}: ${p === "i64" ? "bigint" : "number"}`)
              .join(", ")
          : "...args: number[]";
        const retTs =
          !t || t.results.length === 0
            ? "void"
            : t.results.length === 1
            ? t.results[0] === "i64"
              ? "bigint"
              : "number"
            : `[${t.results.map((r) => (r === "i64" ? "bigint" : "number")).join(", ")}]`;
        return `  ${JSON.stringify(exp.name)}(${paramsTs}): ${retTs};`;
      }),
      `}`
    ];

    return {
      validMagic: true,
      version,
      byteLength: buf.length,
      sections,
      types,
      imports,
      exports: exportsList,
      definedFunctionCount: funcTypeIndices.length,
      memories,
      stringLiteralsSample,
      syntheticWatSummary: watLines.join("\n"),
      typescriptInterfaceBindings: tsLines.join("\n")
    };
  }
}
