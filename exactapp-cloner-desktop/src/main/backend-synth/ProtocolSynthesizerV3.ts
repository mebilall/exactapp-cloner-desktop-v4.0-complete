import YAML from "yaml";
import { parse as parseGraphQl, type DocumentNode, type OperationDefinitionNode } from "graphql";
import { unpack as msgpackUnpack } from "msgpackr";
import type {
  AuthMechanismMetadata,
  CapturedHttpExchange,
  CapturedScriptAsset,
  CapturedSseEvent,
  CapturedWebSocketFrame
} from "../../shared/types";

const UUID_SEG_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OBJECT_ID_SEG_RE = /^[0-9a-f]{24}$/i;
const ULID_SEG_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const NUMERIC_SEG_RE = /^\d+$/;
const PREFIXED_ID_SEG_RE = /^([a-z]{2,6})_[A-Za-z0-9]{8,}$/i;

export interface SynthesizedProtocolsResult {
  harObject: Record<string, unknown>;
  openApiYaml: string;
  openApiObject: Record<string, any>;
  restEndpointsCount: number;
  graphQlSchemaSdl: string;
  graphQlOperationsCount: number;
  realtimeProtocol: {
    webSocketEndpoints: Array<{
      url: string;
      totalFrames: number;
      protocolsDetected: string[];
      messageChannels: Array<{
        eventOrType: string;
        direction: "sent" | "received" | "bidirectional";
        format: string;
        sampleSchema: unknown;
      }>;
    }>;
    sseStreams: Array<{
      url: string;
      eventNames: string[];
      totalEvents: number;
      samplePayloads: unknown[];
    }>;
  };
}

export class ProtocolSynthesizerV3 {
  public synthesizeAll(params: {
    appTitle: string;
    pageUrl: string;
    httpExchanges: CapturedHttpExchange[];
    wsFrames: CapturedWebSocketFrame[];
    sseEvents: CapturedSseEvent[];
    scripts: CapturedScriptAsset[];
    authMechanisms: AuthMechanismMetadata[];
  }): SynthesizedProtocolsResult {
    const harObject = this.buildHarArchive(params.httpExchanges, params.appTitle, params.pageUrl);
    const { openApiObject, openApiYaml, restEndpointsCount } = this.synthesizeOpenApi31(
      params.httpExchanges,
      params.appTitle,
      params.authMechanisms
    );
    const { graphQlSchemaSdl, graphQlOperationsCount } = this.synthesizeGraphQl(
      params.httpExchanges,
      params.scripts
    );
    const realtimeProtocol = this.synthesizeRealtime(params.wsFrames, params.sseEvents);

    return {
      harObject,
      openApiYaml,
      openApiObject,
      restEndpointsCount,
      graphQlSchemaSdl,
      graphQlOperationsCount,
      realtimeProtocol
    };
  }

  /**
   * 1. Standards-compliant HAR 1.2 Archive (compatible with REA 7.1.0 `inspect-web-network-capture` and `environment-build`)
   */
  public buildHarArchive(
    exchanges: CapturedHttpExchange[],
    pageTitle: string,
    pageUrl: string
  ): Record<string, unknown> {
    const pageId = "page_1";
    const startedDateTime = exchanges[0]?.timestampIso || new Date().toISOString();

    const entries = exchanges.map((ex) => {
      let queryString: Array<{ name: string; value: string }> = [];
      try {
        const u = new URL(ex.url);
        queryString = Array.from(u.searchParams.entries()).map(([name, value]) => ({
          name,
          value
        }));
      } catch {
        queryString = [];
      }

      const reqHeaders = Object.entries(ex.requestHeaders || {}).map(([name, value]) => ({
        name,
        value
      }));
      const resHeaders = Object.entries(ex.responseHeaders || {}).map(([name, value]) => ({
        name,
        value
      }));

      const reqMime =
        ex.requestHeaders["content-type"] ||
        ex.requestHeaders["Content-Type"] ||
        "application/json";

      return {
        pageref: pageId,
        startedDateTime: ex.timestampIso,
        time: ex.durationMs,
        request: {
          method: ex.method,
          url: ex.url,
          httpVersion: "HTTP/1.1",
          cookies: [],
          headers: reqHeaders,
          queryString,
          ...(ex.requestBody
            ? {
                postData: {
                  mimeType: reqMime,
                  text: ex.requestBody
                }
              }
            : {}),
          headersSize: -1,
          bodySize: ex.requestBody ? Buffer.byteLength(ex.requestBody, "utf8") : 0
        },
        response: {
          status: ex.status,
          statusText: ex.statusText || "OK",
          httpVersion: "HTTP/1.1",
          cookies: [],
          headers: resHeaders,
          content: {
            size: ex.responseBody ? Buffer.byteLength(ex.responseBody, "utf8") : 0,
            mimeType: ex.mimeType || "application/json",
            ...(ex.responseBody !== undefined ? { text: ex.responseBody } : {})
          },
          redirectURL: "",
          headersSize: -1,
          bodySize: ex.responseBody ? Buffer.byteLength(ex.responseBody, "utf8") : 0
        },
        cache: {},
        timings: {
          send: 1,
          wait: Math.max(1, ex.durationMs - 2),
          receive: 1
        }
      };
    });

    return {
      log: {
        version: "1.2",
        creator: {
          name: "ExactApp Cloner Desktop",
          version: "3.0.0"
        },
        pages: [
          {
            startedDateTime,
            id: pageId,
            title: pageTitle || pageUrl || "Captured Application",
            pageTimings: { onContentLoad: -1, onLoad: -1 }
          }
        ],
        entries
      }
    };
  }

  /**
   * 2. Canonicalized OpenAPI 3.1 Specification Generator
   */
  public synthesizeOpenApi31(
    exchanges: CapturedHttpExchange[],
    appTitle: string,
    authMechanisms: AuthMechanismMetadata[]
  ): { openApiObject: Record<string, any>; openApiYaml: string; restEndpointsCount: number } {
    const apiCalls = exchanges.filter((ex) => this.isApiExchange(ex));
    const servers = new Set<string>();
    const routeGroups = new Map<
      string,
      {
        canonicalPath: string;
        pathParams: string[];
        method: string;
        calls: CapturedHttpExchange[];
      }
    >();

    for (const call of apiCalls) {
      if (call.origin && call.origin !== "unknown") {
        servers.add(call.origin);
      }
      const { canonicalPath, pathParams } = this.canonicalizePath(call.pathname);
      const method = call.method.toLowerCase();
      const key = `${method.toUpperCase()} ${canonicalPath}`;
      const existing = routeGroups.get(key);
      if (existing) {
        existing.calls.push(call);
      } else {
        routeGroups.set(key, {
          canonicalPath,
          pathParams,
          method,
          calls: [call]
        });
      }
    }

    const pathsObj: Record<string, Record<string, any>> = {};
    let restEndpointsCount = 0;

    for (const group of routeGroups.values()) {
      restEndpointsCount++;
      if (!pathsObj[group.canonicalPath]) {
        pathsObj[group.canonicalPath] = {};
      }

      // Collect path + query parameters
      const parameters: any[] = group.pathParams.map((pName) => ({
        name: pName,
        in: "path",
        required: true,
        schema: { type: "string" }
      }));

      const queryMap = new Map<string, string[]>();
      for (const c of group.calls) {
        try {
          const u = new URL(c.url);
          for (const [qk, qv] of u.searchParams.entries()) {
            const arr = queryMap.get(qk) || [];
            arr.push(qv);
            queryMap.set(qk, arr);
          }
        } catch {
          // ignore
        }
      }
      for (const [qk, vals] of queryMap.entries()) {
        parameters.push({
          name: qk,
          in: "query",
          required: vals.length === group.calls.length,
          schema: this.inferPrimitiveStringSchema(vals[0] || "")
        });
      }

      // Infer Request Body JSON Schema across calls
      const reqJsonSamples: unknown[] = [];
      for (const c of group.calls) {
        if (c.requestBody) {
          try {
            reqJsonSamples.push(JSON.parse(c.requestBody));
          } catch {
            // non-json body
          }
        }
      }

      // Infer Response Schemas grouped by HTTP status code
      const resByStatus = new Map<string, unknown[]>();
      for (const c of group.calls) {
        const code = String(c.status || 200);
        const arr = resByStatus.get(code) || [];
        if (c.responseBody) {
          try {
            arr.push(JSON.parse(c.responseBody));
          } catch {
            arr.push(c.responseBody.slice(0, 200));
          }
        }
        resByStatus.set(code, arr);
      }

      const responsesObj: Record<string, any> = {};
      for (const [code, samples] of resByStatus.entries()) {
        responsesObj[code] = {
          description: `Observed HTTP ${code} response (${samples.length} sample(s))`,
          ...(samples.length > 0
            ? {
                content: {
                  "application/json": {
                    schema: this.inferMergedJsonSchema(samples)
                  }
                }
              }
            : {})
        };
      }
      if (Object.keys(responsesObj).length === 0) {
        responsesObj["200"] = { description: "Observed HTTP 200 OK" };
      }

      const operationObj: Record<string, any> = {
        operationId: this.buildOperationId(group.method, group.canonicalPath),
        summary: `${group.method.toUpperCase()} ${group.canonicalPath} (${group.calls.length} recorded call(s))`,
        ...(parameters.length > 0 ? { parameters } : {}),
        ...(reqJsonSamples.length > 0
          ? {
              requestBody: {
                required: true,
                content: {
                  "application/json": {
                    schema: this.inferMergedJsonSchema(reqJsonSamples)
                  }
                }
              }
            }
          : {}),
        responses: responsesObj
      };

      pathsObj[group.canonicalPath][group.method] = operationObj;
    }

    const securitySchemes: Record<string, any> = {};
    for (const auth of authMechanisms) {
      if (auth.kind === "bearer_jwt" || auth.kind === "bearer_opaque") {
        securitySchemes.BearerAuth = {
          type: "http",
          scheme: "bearer",
          ...(auth.kind === "bearer_jwt" ? { bearerFormat: "JWT" } : {})
        };
      } else if (auth.kind === "cookie_session") {
        securitySchemes[`Cookie_${auth.headerOrCookieName.replace(/[^A-Za-z0-9_]/g, "_")}`] = {
          type: "apiKey",
          in: "cookie",
          name: auth.headerOrCookieName
        };
      } else if (auth.kind === "api_key_header" || auth.kind === "csrf_header") {
        securitySchemes[`Header_${auth.headerOrCookieName.replace(/[^A-Za-z0-9_]/g, "_")}`] = {
          type: "apiKey",
          in: "header",
          name: auth.headerOrCookieName
        };
      }
    }

    const openApiObject: Record<string, any> = {
      openapi: "3.1.0",
      info: {
        title: `${appTitle || "Captured Web Application"} — Behavioral Backend Specification`,
        version: "1.0.0",
        description:
          "Deterministically synthesized from live CDP network exchanges by ExactApp Cloner Desktop v3.0"
      },
      servers: Array.from(servers).map((url) => ({ url })),
      ...(Object.keys(securitySchemes).length > 0
        ? { components: { securitySchemes } }
        : {}),
      paths: pathsObj
    };

    return {
      openApiObject,
      openApiYaml: YAML.stringify(openApiObject),
      restEndpointsCount
    };
  }

  public canonicalizePath(pathname: string): { canonicalPath: string; pathParams: string[] } {
    const rawSegments = (pathname || "/").split("/").filter(Boolean);
    const pathParams: string[] = [];
    const outSegments: string[] = [];

    rawSegments.forEach((seg, idx) => {
      const prevNoun = idx > 0 ? rawSegments[idx - 1].replace(/s$/i, "") : "item";
      const cleanPrefix = prevNoun.replace(/[^A-Za-z0-9]/g, "") || "resource";

      if (
        UUID_SEG_RE.test(seg) ||
        OBJECT_ID_SEG_RE.test(seg) ||
        ULID_SEG_RE.test(seg) ||
        NUMERIC_SEG_RE.test(seg) ||
        PREFIXED_ID_SEG_RE.test(seg)
      ) {
        const paramName = `${cleanPrefix}Id`;
        const uniqueName = pathParams.includes(paramName)
          ? `${paramName}${pathParams.length + 1}`
          : paramName;
        pathParams.push(uniqueName);
        outSegments.push(`{${uniqueName}}`);
      } else {
        outSegments.push(seg);
      }
    });

    return {
      canonicalPath: "/" + outSegments.join("/"),
      pathParams
    };
  }

  private isApiExchange(ex: CapturedHttpExchange): boolean {
    const p = ex.pathname.toLowerCase();
    if (/\.(js|mjs|css|png|jpg|jpeg|gif|svg|woff2?|ttf|ico|map|wasm)$/i.test(p)) {
      return false;
    }
    if (p.includes("graphql")) return false; // Handled by GraphQL synthesizer, though HAR keeps it
    if (ex.resourceType === "XHR" || ex.resourceType === "Fetch") return true;
    if (p.startsWith("/api/") || p.startsWith("/v1/") || p.startsWith("/v2/") || p.startsWith("/trpc/")) {
      return true;
    }
    if ((ex.mimeType || "").toLowerCase().includes("application/json")) return true;
    return false;
  }

  private buildOperationId(method: string, canonicalPath: string): string {
    const parts = canonicalPath
      .split("/")
      .filter(Boolean)
      .map((p) => p.replace(/[{}]/g, "By_"))
      .join("_")
      .replace(/[^A-Za-z0-9_]/g, "_");
    return `${method}_${parts || "root"}`;
  }

  public inferMergedJsonSchema(samples: unknown[], depth = 0): Record<string, any> {
    if (depth > 8 || samples.length === 0) return { type: "object" };
    const nonNull = samples.filter((s) => s !== null && s !== undefined);
    if (nonNull.length === 0) return { type: "null" };

    const first = nonNull[0];
    if (Array.isArray(first)) {
      const allItems = nonNull.flatMap((arr) => (Array.isArray(arr) ? arr.slice(0, 10) : []));
      return {
        type: "array",
        items: allItems.length > 0 ? this.inferMergedJsonSchema(allItems, depth + 1) : {}
      };
    }

    if (typeof first === "object") {
      const propSamples = new Map<string, unknown[]>();
      const presenceCount = new Map<string, number>();

      for (const obj of nonNull) {
        if (!obj || typeof obj !== "object" || Array.isArray(obj)) continue;
        for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
          presenceCount.set(k, (presenceCount.get(k) ?? 0) + 1);
          const list = propSamples.get(k) || [];
          list.push(v);
          propSamples.set(k, list);
        }
      }

      const properties: Record<string, any> = {};
      const required: string[] = [];
      for (const [k, vals] of propSamples.entries()) {
        properties[k] = this.inferMergedJsonSchema(vals, depth + 1);
        if ((presenceCount.get(k) ?? 0) === nonNull.length) {
          required.push(k);
        }
      }

      return {
        type: "object",
        properties,
        ...(required.length > 0 ? { required } : {})
      };
    }

    if (typeof first === "boolean") return { type: "boolean" };
    if (typeof first === "number") {
      const allInts = nonNull.every((n) => typeof n === "number" && Number.isInteger(n));
      return { type: allInts ? "integer" : "number" };
    }
    if (typeof first === "string") {
      return this.inferPrimitiveStringSchema(first);
    }

    return {};
  }

  private inferPrimitiveStringSchema(val: string): Record<string, any> {
    if (UUID_SEG_RE.test(val)) return { type: "string", format: "uuid" };
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(val)) {
      return { type: "string", format: "date-time" };
    }
    if (/^https?:\/\//.test(val)) return { type: "string", format: "uri" };
    return { type: "string" };
  }

  /**
   * 3. GraphQL Schema Reconstructor (from Network `/graphql` calls + AST `gql` query literals)
   */
  public synthesizeGraphQl(
    exchanges: CapturedHttpExchange[],
    scripts: CapturedScriptAsset[]
  ): { graphQlSchemaSdl: string; graphQlOperationsCount: number } {
    const queryFields = new Map<string, string>();
    const mutationFields = new Map<string, string>();
    const subscriptionFields = new Map<string, string>();
    const objectTypes = new Map<string, Map<string, string>>();
    let opsCount = 0;

    const recordObjectShape = (typeName: string, obj: Record<string, unknown>) => {
      const cleanType = typeName.replace(/[^A-Za-z0-9_]/g, "") || "AnonymousType";
      if (!objectTypes.has(cleanType)) {
        objectTypes.set(cleanType, new Map());
      }
      const fieldMap = objectTypes.get(cleanType)!;
      for (const [k, v] of Object.entries(obj)) {
        if (k === "__typename") continue;
        fieldMap.set(k, this.inferGraphQlFieldType(k, v, recordObjectShape));
      }
    };

    const registerDocument = (doc: DocumentNode, responseData?: Record<string, unknown>) => {
      for (const def of doc.definitions) {
        if (def.kind !== "OperationDefinition") continue;
        const op = def as OperationDefinitionNode;
        opsCount++;
        for (const sel of op.selectionSet.selections) {
          if (sel.kind !== "Field") continue;
          const fieldName = sel.name.value;
          const argsList = (sel.arguments || []).map((a) => `${a.name.value}: JSON`).join(", ");
          const sigKey = argsList ? `${fieldName}(${argsList})` : fieldName;

          let returnType = "JSON";
          const fieldResp = responseData ? responseData[fieldName] : undefined;
          if (fieldResp && typeof fieldResp === "object") {
            const sample = Array.isArray(fieldResp) ? fieldResp[0] : fieldResp;
            if (sample && typeof sample === "object") {
              const tName =
                String((sample as any).__typename || "") ||
                fieldName.charAt(0).toUpperCase() + fieldName.slice(1).replace(/s$/, "") + "Payload";
              recordObjectShape(tName, sample as Record<string, unknown>);
              returnType = Array.isArray(fieldResp) ? `[${tName}!]` : tName;
            }
          }

          if (op.operation === "mutation") {
            mutationFields.set(sigKey, returnType);
          } else if (op.operation === "subscription") {
            subscriptionFields.set(sigKey, returnType);
          } else {
            queryFields.set(sigKey, returnType);
          }
        }
      }
    };

    // A. Inspect captured HTTP GraphQL calls
    for (const ex of exchanges) {
      const isGql =
        ex.pathname.toLowerCase().includes("graphql") ||
        (ex.requestBody && ex.requestBody.includes('"query"') && ex.requestBody.includes("{"));
      if (!isGql || !ex.requestBody) continue;

      try {
        const parsedReq = JSON.parse(ex.requestBody);
        const items = Array.isArray(parsedReq) ? parsedReq : [parsedReq];
        let parsedRes: any = null;
        if (ex.responseBody) {
          try {
            parsedRes = JSON.parse(ex.responseBody);
          } catch {
            parsedRes = null;
          }
        }

        items.forEach((item, idx) => {
          if (typeof item?.query === "string") {
            try {
              const doc = parseGraphQl(item.query);
              const resItem = Array.isArray(parsedRes) ? parsedRes[idx] : parsedRes;
              registerDocument(doc, resItem?.data);
            } catch {
              // ignore invalid query string
            }
          }
        });
      } catch {
        // ignore
      }
    }

    // B. Scan JS bundles for embedded GraphQL operations (`query Foo { ... }`, `mutation Bar { ... }`)
    const gqlRegex = /\b(?:query|mutation|subscription)\s+[A-Za-z_][A-Za-z0-9_]*\s*(?:\([^)]*\))?\s*\{[^{}]{10,1200}\}/g;
    for (const s of scripts) {
      const sample = s.source.length > 800_000 ? s.source.slice(0, 800_000) : s.source;
      const matches = sample.match(gqlRegex) || [];
      for (const m of matches.slice(0, 25)) {
        try {
          registerDocument(parseGraphQl(m));
        } catch {
          // ignore regex false positive
        }
      }
    }

    if (
      queryFields.size === 0 &&
      mutationFields.size === 0 &&
      subscriptionFields.size === 0
    ) {
      return {
        graphQlSchemaSdl: "# No GraphQL operations were observed in this session.\n",
        graphQlOperationsCount: 0
      };
    }

    const lines: string[] = [
      "# Deterministically reconstructed GraphQL Schema (ExactApp Cloner Desktop v3.0)",
      "scalar JSON",
      "scalar DateTime",
      ""
    ];

    for (const [typeName, fields] of objectTypes.entries()) {
      if (fields.size === 0) continue;
      lines.push(`type ${typeName} {`);
      for (const [fName, fType] of fields.entries()) {
        lines.push(`  ${fName}: ${fType}`);
      }
      lines.push("}", "");
    }

    if (queryFields.size > 0) {
      lines.push("type Query {");
      for (const [sig, ret] of queryFields.entries()) {
        lines.push(`  ${sig}: ${ret}`);
      }
      lines.push("}", "");
    }

    if (mutationFields.size > 0) {
      lines.push("type Mutation {");
      for (const [sig, ret] of mutationFields.entries()) {
        lines.push(`  ${sig}: ${ret}`);
      }
      lines.push("}", "");
    }

    if (subscriptionFields.size > 0) {
      lines.push("type Subscription {");
      for (const [sig, ret] of subscriptionFields.entries()) {
        lines.push(`  ${sig}: ${ret}`);
      }
      lines.push("}", "");
    }

    return {
      graphQlSchemaSdl: lines.join("\n"),
      graphQlOperationsCount: opsCount
    };
  }

  private inferGraphQlFieldType(
    key: string,
    val: unknown,
    recordObj: (name: string, obj: Record<string, unknown>) => void
  ): string {
    if (val === null || val === undefined) return "JSON";
    if (key === "id" || /Id$/.test(key)) return "ID!";
    if (typeof val === "boolean") return "Boolean!";
    if (typeof val === "number") return Number.isInteger(val) ? "Int!" : "Float!";
    if (typeof val === "string") {
      return /^\d{4}-\d{2}-\d{2}T/.test(val) ? "DateTime" : "String";
    }
    if (Array.isArray(val)) {
      if (val.length === 0) return "[JSON!]!";
      const inner = this.inferGraphQlFieldType(key, val[0], recordObj);
      return `[${inner}]!`;
    }
    if (typeof val === "object") {
      const subName =
        String((val as any).__typename || "") ||
        key.charAt(0).toUpperCase() + key.slice(1) + "Node";
      recordObj(subName, val as Record<string, unknown>);
      return subName;
    }
    return "JSON";
  }

  /**
   * 4. Realtime Stream & Binary WebSocket Decoder (JSON, GraphQL-WS, Socket.IO, MsgPack, Protobuf Wire, Yjs CRDT, SSE)
   */
  public synthesizeRealtime(
    wsFrames: CapturedWebSocketFrame[],
    sseEvents: CapturedSseEvent[]
  ): SynthesizedProtocolsResult["realtimeProtocol"] {
    const wsByUrl = new Map<string, CapturedWebSocketFrame[]>();
    for (const f of wsFrames) {
      const list = wsByUrl.get(f.url) || [];
      list.push(f);
      wsByUrl.set(f.url, list);
    }

    const webSocketEndpoints: SynthesizedProtocolsResult["realtimeProtocol"]["webSocketEndpoints"] = [];

    for (const [url, frames] of wsByUrl.entries()) {
      const protocols = new Set<string>();
      const channelMap = new Map<
        string,
        {
          eventOrType: string;
          directions: Set<"sent" | "received">;
          format: string;
          samples: unknown[];
        }
      >();

      for (const frame of frames) {
        const decoded = this.decodeWsFrame(frame);
        frame.decodedFormat = decoded.format;
        frame.decodedPreview = decoded.preview;
        protocols.add(decoded.format);

        const chKey = `${decoded.format}::${decoded.channelName}`;
        const existing = channelMap.get(chKey);
        if (existing) {
          existing.directions.add(frame.direction);
          if (existing.samples.length < 10 && decoded.preview !== undefined) {
            existing.samples.push(decoded.preview);
          }
        } else {
          channelMap.set(chKey, {
            eventOrType: decoded.channelName,
            directions: new Set([frame.direction]),
            format: decoded.format,
            samples: decoded.preview !== undefined ? [decoded.preview] : []
          });
        }
      }

      webSocketEndpoints.push({
        url,
        totalFrames: frames.length,
        protocolsDetected: Array.from(protocols),
        messageChannels: Array.from(channelMap.values()).map((c) => ({
          eventOrType: c.eventOrType,
          direction:
            c.directions.size > 1
              ? "bidirectional"
              : c.directions.has("sent")
              ? "sent"
              : "received",
          format: c.format,
          sampleSchema: this.inferMergedJsonSchema(c.samples)
        }))
      });
    }

    // Group SSE streams
    const sseByUrl = new Map<string, CapturedSseEvent[]>();
    for (const ev of sseEvents) {
      const list = sseByUrl.get(ev.url) || [];
      list.push(ev);
      sseByUrl.set(ev.url, list);
    }

    const sseStreams = Array.from(sseByUrl.entries()).map(([url, events]) => ({
      url,
      eventNames: Array.from(new Set(events.map((e) => e.eventName))),
      totalEvents: events.length,
      samplePayloads: events.slice(0, 8).map((e) => {
        try {
          return JSON.parse(e.data);
        } catch {
          return e.data.slice(0, 300);
        }
      })
    }));

    return { webSocketEndpoints, sseStreams };
  }

  private decodeWsFrame(frame: CapturedWebSocketFrame): {
    format: NonNullable<CapturedWebSocketFrame["decodedFormat"]>;
    channelName: string;
    preview: unknown;
  } {
    if (frame.opcode === 1) {
      const txt = frame.payloadData.trim();
      // Socket.IO engine frame (`42["eventName", { ... }]`)
      const sioMatch = txt.match(/^\d+\[(.*)\]$/s);
      if (sioMatch) {
        try {
          const arr = JSON.parse(`[${sioMatch[1]}]`);
          return {
            format: "json",
            channelName: `socketio:${String(arr[0] || "message")}`,
            preview: arr[1] ?? arr
          };
        } catch {
          // fall through
        }
      }

      if (txt.startsWith("{") || txt.startsWith("[")) {
        try {
          const obj = JSON.parse(txt);
          if (obj && typeof obj === "object" && !Array.isArray(obj)) {
            if (
              ["connection_init", "connection_ack", "subscribe", "next", "complete"].includes(
                String(obj.type)
              ) &&
              ("payload" in obj || "id" in obj)
            ) {
              return {
                format: "graphql_ws",
                channelName: String(obj.type),
                preview: obj
              };
            }
            const evName =
              obj.type || obj.event || obj.action || obj.op || obj.channel || obj.method || "json_message";
            return {
              format: "json",
              channelName: String(evName),
              preview: obj
            };
          }
          return { format: "json", channelName: "json_array", preview: obj };
        } catch {
          // fall through
        }
      }

      return { format: "text", channelName: "raw_text", preview: txt.slice(0, 240) };
    }

    // Binary WebSocket frame (CDP encodes binary WebSocket payloadData as base64)
    const buf = Buffer.from(frame.payloadData || "", "base64");

    // 1. Try MsgPack decoding
    if (buf.length >= 2) {
      try {
        const unpacked = msgpackUnpack(buf);
        if (unpacked && typeof unpacked === "object") {
          const ch =
            (unpacked as any).type ||
            (unpacked as any).event ||
            (unpacked as any).op ||
            "msgpack_object";
          return {
            format: "msgpack",
            channelName: String(ch),
            preview: unpacked
          };
        }
      } catch {
        // Not MsgPack
      }
    }

    // 2. Check Yjs sync / awareness framing (`msgType 0 = sync`, `msgType 1 = awareness`, second varint `0..2`)
    if (buf.length >= 4 && (buf[0] === 0 || buf[0] === 1) && buf[1] <= 3) {
      return {
        format: "yjs_crdt",
        channelName: buf[0] === 0 ? `yjs_sync_step_${buf[1]}` : "yjs_awareness",
        preview: { byteLength: buf.length, syncType: buf[0], subType: buf[1] }
      };
    }

    // 3. Try raw Protobuf wire-format tag inspection
    const protoFields = this.tryDecodeProtobufWireTags(buf);
    if (protoFields && protoFields.length >= 1) {
      return {
        format: "protobuf_wire",
        channelName: "protobuf_frame",
        preview: { byteLength: buf.length, fields: protoFields }
      };
    }

    return {
      format: "binary_base64",
      channelName: "binary_frame",
      preview: { byteLength: buf.length, hexHead: buf.subarray(0, 24).toString("hex") }
    };
  }

  private tryDecodeProtobufWireTags(
    buf: Buffer
  ): Array<{ fieldNumber: number; wireType: number; valuePreview: unknown }> | null {
    if (buf.length < 2 || buf.length > 65536) return null;
    const fields: Array<{ fieldNumber: number; wireType: number; valuePreview: unknown }> = [];
    let offset = 0;

    const readVarint = (): number | null => {
      let result = 0;
      let shift = 0;
      while (offset < buf.length && shift < 35) {
        const b = buf[offset++];
        result |= (b & 0x7f) << shift;
        if ((b & 0x80) === 0) return result >>> 0;
        shift += 7;
      }
      return null;
    };

    while (offset < buf.length && fields.length < 20) {
      const tag = readVarint();
      if (tag === null || tag === 0) return null;
      const wireType = tag & 0x07;
      const fieldNumber = tag >>> 3;
      if (fieldNumber < 1 || fieldNumber > 4096) return null;

      if (wireType === 0) {
        const v = readVarint();
        if (v === null) return null;
        fields.push({ fieldNumber, wireType, valuePreview: v });
      } else if (wireType === 2) {
        const len = readVarint();
        if (len === null || offset + len > buf.length) return null;
        const slice = buf.subarray(offset, offset + len);
        offset += len;
        const asUtf8 = slice.toString("utf8");
        const printable = /^[\x20-\x7e\s]+$/.test(asUtf8);
        fields.push({
          fieldNumber,
          wireType,
          valuePreview: printable ? asUtf8.slice(0, 120) : `<bytes:${len}>`
        });
      } else if (wireType === 1) {
        if (offset + 8 > buf.length) return null;
        offset += 8;
        fields.push({ fieldNumber, wireType, valuePreview: "<fixed64>" });
      } else if (wireType === 5) {
        if (offset + 4 > buf.length) return null;
        offset += 4;
        fields.push({ fieldNumber, wireType, valuePreview: "<fixed32>" });
      } else {
        return null;
      }
    }

    return offset === buf.length && fields.length > 0 ? fields : null;
  }
}
