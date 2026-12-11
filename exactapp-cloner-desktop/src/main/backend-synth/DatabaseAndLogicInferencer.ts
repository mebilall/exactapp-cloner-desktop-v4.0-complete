import type {
  CapturedHttpExchange,
  FeatureSliceRecord,
  IndexedDbDatabaseSnapshot
} from "../../shared/types";
import { ProtocolSynthesizerV3 } from "./ProtocolSynthesizerV3";

interface InferredField {
  name: string;
  prismaType: string;
  isOptional: boolean;
  isList: boolean;
  isPrimaryKey?: boolean;
  isUnique?: boolean;
  relationTargetModel?: string;
}

interface InferredModel {
  name: string;
  sourceEvidence: Set<string>;
  fields: Map<string, InferredField>;
}

export class DatabaseAndLogicInferencer {
  private readonly protoHelper = new ProtocolSynthesizerV3();

  /**
   * 1. Infers normalized Prisma / PostgreSQL schema from REST JSON entities + IndexedDB object stores!
   */
  public inferPrismaSchema(params: {
    httpExchanges: CapturedHttpExchange[];
    indexedDbs: IndexedDbDatabaseSnapshot[];
  }): { prismaSchema: string; modelsCount: number } {
    const models = new Map<string, InferredModel>();

    const ensureModel = (rawName: string, evidence: string): InferredModel => {
      const pascal = this.toPascalCaseSingular(rawName);
      let m = models.get(pascal);
      if (!m) {
        m = {
          name: pascal,
          sourceEvidence: new Set([evidence]),
          fields: new Map()
        };
        models.set(pascal, m);
      } else {
        m.sourceEvidence.add(evidence);
      }
      return m;
    };

    const observeEntityRecord = (
      rawModelName: string,
      record: Record<string, unknown>,
      evidence: string,
      depth = 0
    ) => {
      if (depth > 3) return;
      const model = ensureModel(rawModelName, evidence);

      for (const [rawKey, val] of Object.entries(record)) {
        if (!rawKey || rawKey.startsWith("__")) continue;
        const fieldName = rawKey.replace(/[^A-Za-z0-9_]/g, "_");

        // Nested array of entity objects -> 1:N child relation
        if (
          Array.isArray(val) &&
          val.length > 0 &&
          val[0] &&
          typeof val[0] === "object" &&
          !Array.isArray(val[0]) &&
          ("id" in (val[0] as any) || "_id" in (val[0] as any))
        ) {
          const childModelName = this.toPascalCaseSingular(fieldName);
          observeEntityRecord(
            childModelName,
            val[0] as Record<string, unknown>,
            `${evidence} -> ${fieldName}[]`,
            depth + 1
          );
          model.fields.set(fieldName, {
            name: fieldName,
            prismaType: childModelName,
            isOptional: false,
            isList: true,
            relationTargetModel: childModelName
          });
          continue;
        }

        const existing = model.fields.get(fieldName);
        const inferred = this.inferPrismaField(fieldName, val);
        if (!existing) {
          model.fields.set(fieldName, inferred);
        } else if (val === null || val === undefined) {
          existing.isOptional = true;
        } else if (existing.prismaType === "Json" && inferred.prismaType !== "Json") {
          existing.prismaType = inferred.prismaType;
        }
      }

      // Ensure every model has a primary key `id`
      if (!model.fields.has("id")) {
        model.fields.set("id", {
          name: "id",
          prismaType: "String",
          isOptional: false,
          isList: false,
          isPrimaryKey: true
        });
      } else {
        model.fields.get("id")!.isPrimaryKey = true;
        model.fields.get("id")!.isOptional = false;
      }
    };

    // A. Inspect REST JSON responses & request bodies
    for (const ex of params.httpExchanges) {
      if (!ex.responseBody) continue;
      if (!ex.mimeType.toLowerCase().includes("json") && !ex.responseBody.trim().startsWith("{") && !ex.responseBody.trim().startsWith("[")) {
        continue;
      }

      const noun = this.extractResourceNounFromPath(ex.pathname);
      if (!noun) continue;

      try {
        const parsed = JSON.parse(ex.responseBody);
        const records = this.extractEntityRecords(parsed, noun);
        for (const rec of records.slice(0, 12)) {
          observeEntityRecord(noun, rec, `${ex.method} ${ex.pathname}`);
        }
      } catch {
        // ignore
      }
    }

    // B. Inspect IndexedDB Object Stores (goldmine for local-first editors & canvas apps!)
    for (const db of params.indexedDbs) {
      for (const store of db.objectStores) {
        const model = ensureModel(store.name, `IndexedDB ${db.name}.${store.name}`);
        for (const idx of store.indexes) {
          if (typeof idx.keyPath === "string" && idx.unique) {
            const f = model.fields.get(idx.keyPath);
            if (f) f.isUnique = true;
          }
        }
        for (const sample of store.sampleRecords.slice(0, 10)) {
          if (sample && typeof sample === "object" && !Array.isArray(sample)) {
            observeEntityRecord(
              store.name,
              sample as Record<string, unknown>,
              `IndexedDB ${db.name}.${store.name}`
            );
          }
        }
      }
    }

    const lines: string[] = [
      "// Deterministically Inferred Relational Database Schema (ExactApp Cloner Desktop v3.0)",
      "// Synthesized from live API entity payloads, foreign-key references, and IndexedDB object stores.",
      "",
      "datasource db {",
      '  provider = "postgresql"',
      '  url      = env("DATABASE_URL")',
      "}",
      "",
      "generator client {",
      '  provider = "prisma-client-js"',
      "}",
      ""
    ];

    if (models.size === 0) {
      lines.push(
        "// No structured JSON entity endpoints or IndexedDB object stores were observed in this session."
      );
      return { prismaSchema: lines.join("\n") + "\n", modelsCount: 0 };
    }

    for (const model of models.values()) {
      lines.push(`/// Evidence: ${Array.from(model.sourceEvidence).slice(0, 4).join(" | ")}`);
      lines.push(`model ${model.name} {`);

      for (const field of model.fields.values()) {
        const typeSuffix = field.isList ? "[]" : field.isOptional && !field.isPrimaryKey ? "?" : "";
        const attrs: string[] = [];

        if (field.isPrimaryKey) {
          attrs.push(
            field.prismaType === "Int" ? "@id @default(autoincrement())" : "@id @default(cuid())"
          );
        } else if (field.isUnique || field.name === "email" || field.name === "slug") {
          attrs.push("@unique");
        } else if (field.name === "createdAt" || field.name === "created_at") {
          if (field.prismaType === "DateTime") attrs.push("@default(now())");
        } else if (field.name === "updatedAt" || field.name === "updated_at") {
          if (field.prismaType === "DateTime") attrs.push("@updatedAt");
        }

        const attrStr = attrs.length > 0 ? " " + attrs.join(" ") : "";
        lines.push(`  ${field.name.padEnd(20)} ${field.prismaType}${typeSuffix}${attrStr}`);
      }

      lines.push("}", "");
    }

    return {
      prismaSchema: lines.join("\n"),
      modelsCount: models.size
    };
  }

  /**
   * 2. Endpoint Behavioral Logic Matrix (`endpoint-logic-matrix.md`)
   * Links each canonical backend route to the exact Feature Slices, Store mutations, and realtime broadcasts!
   */
  public buildEndpointLogicMatrixMarkdown(params: {
    httpExchanges: CapturedHttpExchange[];
    slices: FeatureSliceRecord[];
  }): string {
    const sliceById = new Map<string, FeatureSliceRecord>();
    for (const s of params.slices) {
      sliceById.set(s.id, s);
    }

    const groups = new Map<
      string,
      {
        method: string;
        canonicalPath: string;
        calls: CapturedHttpExchange[];
        triggeredBySlices: Set<string>;
        associatedStorePaths: Set<string>;
        associatedWsEvents: Set<string>;
        statuses: Set<number>;
      }
    >();

    for (const ex of params.httpExchanges) {
      if (/\.(js|mjs|css|png|svg|woff2?|wasm|map)$/i.test(ex.pathname)) continue;
      const { canonicalPath } = this.protoHelper.canonicalizePath(ex.pathname);
      const key = `${ex.method.toUpperCase()} ${canonicalPath}`;
      let g = groups.get(key);
      if (!g) {
        g = {
          method: ex.method.toUpperCase(),
          canonicalPath,
          calls: [],
          triggeredBySlices: new Set(),
          associatedStorePaths: new Set(),
          associatedWsEvents: new Set(),
          statuses: new Set()
        };
        groups.set(key, g);
      }
      g.calls.push(ex);
      g.statuses.add(ex.status);

      if (ex.sliceId && sliceById.has(ex.sliceId)) {
        const sl = sliceById.get(ex.sliceId)!;
        g.triggeredBySlices.add(`${sl.slug} ("${sl.name}")`);
        for (const sd of sl.stateDiffs.slice(0, 8)) {
          if (sd.path) g.associatedStorePaths.add(`${sd.storeId}.${sd.path}`);
        }
        for (const ws of sl.wsFrames.slice(0, 8)) {
          g.associatedWsEvents.add(`${ws.direction}:${ws.decodedFormat || "ws"}`);
        }
      }
    }

    const md: string[] = [
      "# Backend Endpoint Behavioral Logic Matrix",
      "",
      "Deterministically correlates each backend route with the UI Feature Slices that invoke it, observed status codes, client state mutations, and realtime WebSocket side effects.",
      ""
    ];

    if (groups.size === 0) {
      md.push("_No API calls were captured during this session._");
      return md.join("\n") + "\n";
    }

    for (const g of groups.values()) {
      md.push(`## \`${g.method} ${g.canonicalPath}\``);
      md.push(`- **Observed Invocations:** ${g.calls.length}`);
      md.push(`- **HTTP Status Codes:** ${Array.from(g.statuses).join(", ")}`);
      md.push(
        `- **Triggered By Feature Slices:** ${
          g.triggeredBySlices.size > 0
            ? Array.from(g.triggeredBySlices).join(", ")
            : "Initial page bootstrap / background sync"
        }`
      );
      md.push(
        `- **Correlated Client State Mutations:** ${
          g.associatedStorePaths.size > 0
            ? Array.from(g.associatedStorePaths)
                .map((p) => `\`${p}\``)
                .join(", ")
            : "None observed"
        }`
      );
      md.push(
        `- **Correlated Realtime Side Effects:** ${
          g.associatedWsEvents.size > 0 ? Array.from(g.associatedWsEvents).join(", ") : "None"
        }`
      );

      const sampleCall = g.calls.find((c) => c.responseBody || c.requestBody) || g.calls[0];
      if (sampleCall?.requestBody) {
        md.push("- **Sample Redacted Request Payload:**", "```json", sampleCall.requestBody.slice(0, 1200), "```");
      }
      if (sampleCall?.responseBody) {
        md.push("- **Sample Redacted Response Payload:**", "```json", sampleCall.responseBody.slice(0, 1200), "```");
      }
      md.push("");
    }

    return md.join("\n");
  }

  private inferPrismaField(name: string, val: unknown): InferredField {
    if (name === "id" || name === "_id") {
      return {
        name: "id",
        prismaType: typeof val === "number" ? "Int" : "String",
        isOptional: false,
        isList: false,
        isPrimaryKey: true
      };
    }

    if (val === null || val === undefined) {
      return { name, prismaType: "String", isOptional: true, isList: false };
    }
    if (typeof val === "boolean") {
      return { name, prismaType: "Boolean", isOptional: false, isList: false };
    }
    if (typeof val === "number") {
      return {
        name,
        prismaType: Number.isInteger(val) ? "Int" : "Float",
        isOptional: false,
        isList: false
      };
    }
    if (typeof val === "string") {
      const isDate =
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(val) ||
        /(At|_at|Date|_date)$/i.test(name);
      return {
        name,
        prismaType: isDate && !isNaN(Date.parse(val)) ? "DateTime" : "String",
        isOptional: false,
        isList: false
      };
    }
    if (Array.isArray(val)) {
      if (val.length > 0 && typeof val[0] === "string") {
        return { name, prismaType: "String", isOptional: false, isList: true };
      }
      if (val.length > 0 && typeof val[0] === "number") {
        return { name, prismaType: "Float", isOptional: false, isList: true };
      }
      return { name, prismaType: "Json", isOptional: false, isList: false };
    }
    return { name, prismaType: "Json", isOptional: false, isList: false };
  }

  private extractResourceNounFromPath(pathname: string): string | null {
    const segments = pathname
      .split("/")
      .filter(Boolean)
      .filter(
        (s) =>
          !/^(api|v\d+|rest|trpc|public|internal)$/i.test(s) &&
          !/^[0-9a-f-]{8,}$/i.test(s) &&
          !/^\d+$/.test(s)
      );
    if (segments.length === 0) return null;
    // Pick the primary entity collection noun
    return segments[segments.length - 1];
  }

  private extractEntityRecords(parsed: unknown, fallbackNoun: string): Record<string, unknown>[] {
    if (!parsed) return [];
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object" && !Array.isArray(item)));
    }
    if (typeof parsed === "object") {
      const obj = parsed as Record<string, unknown>;
      // Unwrap common API envelopes (`{ data: [...] }`, `{ items: [...] }`, `{ workflows: [...] }`)
      for (const key of ["data", "items", "results", "records", "nodes", fallbackNoun]) {
        const inner = obj[key];
        if (Array.isArray(inner)) {
          return inner.filter((i): i is Record<string, unknown> => Boolean(i && typeof i === "object" && !Array.isArray(i)));
        }
        if (inner && typeof inner === "object" && !Array.isArray(inner)) {
          return [inner as Record<string, unknown>];
        }
      }
      return [obj];
    }
    return [];
  }

  private toPascalCaseSingular(raw: string): string {
    const singular = raw.replace(/ies$/i, "y").replace(/([^s])s$/i, "$1");
    const pascal = singular
      .split(/[^A-Za-z0-9]+/)
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join("");
    return /^[A-Za-z]/.test(pascal) ? pascal : `Entity${pascal || "Record"}`;
  }
}
