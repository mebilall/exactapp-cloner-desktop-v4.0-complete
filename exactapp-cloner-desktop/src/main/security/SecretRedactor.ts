import type { AuthMechanismMetadata } from "../../shared/types";

const SENSITIVE_HEADER_NAMES = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "api-key",
  "x-auth-token",
  "x-access-token",
  "x-csrf-token",
  "x-xsrf-token",
  "csrf-token",
  "x-supabase-auth",
  "apikey"
]);

const SENSITIVE_JSON_KEY_RE =
  /^(password|passwd|pwd|secret|client_?secret|private_?key|access_?token|refresh_?token|id_?token|api_?key|session_?token|auth_?token|jwt|credit_?card|cvv|ssn)$/i;

const SENSITIVE_QUERY_KEY_RE =
  /^(token|access_?token|refresh_?token|id_?token|api_?key|apikey|key|secret|sig|signature|auth|jwt|session_?id)$/i;

const JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\b/g;
const BEARER_JWT_RE = /\bBearer\s+eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}\b/gi;
const KNOWN_TOKEN_PREFIX_RE =
  /\b(sk-[A-Za-z0-9_-]{18,}|sk-proj-[A-Za-z0-9_-]{18,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{16,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{32,})\b/g;

export class SecretRedactor {
  private redactedCount = 0;
  private readonly observedAuth = new Map<string, AuthMechanismMetadata>();

  public getRedactedCount(): number {
    return this.redactedCount;
  }

  public getObservedAuthMechanisms(): AuthMechanismMetadata[] {
    return Array.from(this.observedAuth.values());
  }

  private recordAuth(meta: AuthMechanismMetadata): void {
    const key = `${meta.kind}:${meta.headerOrCookieName.toLowerCase()}:${meta.observedOnOrigin}`;
    if (!this.observedAuth.has(key)) {
      this.observedAuth.set(key, meta);
    }
  }

  public redactString(input: string): string {
    if (!input || typeof input !== "string") return input;
    let out = input;

    out = out.replace(BEARER_JWT_RE, () => {
      this.redactedCount++;
      return "Bearer <REDACTED_JWT>";
    });

    out = out.replace(JWT_RE, () => {
      this.redactedCount++;
      return "<REDACTED_JWT>";
    });

    out = out.replace(KNOWN_TOKEN_PREFIX_RE, () => {
      this.redactedCount++;
      return "<REDACTED_API_SECRET>";
    });

    // Redact inline cookie-like session assignments in strings
    out = out.replace(
      /\b((?:session|sess|sid|auth|token|jwt|connect\.sid|__Secure-[A-Za-z0-9._-]+|__Host-[A-Za-z0-9._-]+)\s*=\s*)([^;\s"&]{8,})/gi,
      (_m, prefix: string) => {
        this.redactedCount++;
        return `${prefix}<REDACTED_COOKIE_VAL>`;
      }
    );

    return out;
  }

  public redactUrl(rawUrl: string): string {
    if (!rawUrl) return rawUrl;
    try {
      const parsed = new URL(rawUrl);
      let mutated = false;
      for (const [k, v] of Array.from(parsed.searchParams.entries())) {
        if (SENSITIVE_QUERY_KEY_RE.test(k) && v) {
          parsed.searchParams.set(k, "<REDACTED_QUERY_SECRET>");
          this.redactedCount++;
          mutated = true;
        } else if (v && (JWT_RE.test(v) || KNOWN_TOKEN_PREFIX_RE.test(v))) {
          JWT_RE.lastIndex = 0;
          KNOWN_TOKEN_PREFIX_RE.lastIndex = 0;
          parsed.searchParams.set(k, "<REDACTED_QUERY_TOKEN>");
          this.redactedCount++;
          mutated = true;
        }
      }
      if (parsed.password) {
        parsed.password = "REDACTED";
        this.redactedCount++;
        mutated = true;
      }
      return mutated ? parsed.toString() : this.redactString(rawUrl);
    } catch {
      return this.redactString(rawUrl);
    }
  }

  public redactHeaders(
    headers: Record<string, string | string[] | undefined>,
    origin = "unknown"
  ): Record<string, string> {
    const clean: Record<string, string> = {};
    for (const [rawKey, rawVal] of Object.entries(headers || {})) {
      if (rawVal === undefined) continue;
      const valStr = Array.isArray(rawVal) ? rawVal.join("; ") : String(rawVal);
      const lower = rawKey.toLowerCase();

      if (lower === "authorization" || lower === "proxy-authorization") {
        this.redactedCount++;
        if (/^Bearer\s+eyJ/i.test(valStr)) {
          this.recordAuth({ kind: "bearer_jwt", headerOrCookieName: rawKey, observedOnOrigin: origin });
          clean[rawKey] = "Bearer <REDACTED_JWT>";
        } else if (/^Bearer\s+/i.test(valStr)) {
          this.recordAuth({ kind: "bearer_opaque", headerOrCookieName: rawKey, observedOnOrigin: origin });
          clean[rawKey] = "Bearer <REDACTED_BEARER_TOKEN>";
        } else if (/^Basic\s+/i.test(valStr)) {
          this.recordAuth({ kind: "basic", headerOrCookieName: rawKey, observedOnOrigin: origin });
          clean[rawKey] = "Basic <REDACTED_BASIC_AUTH>";
        } else {
          clean[rawKey] = "<REDACTED_AUTH_HEADER>";
        }
      } else if (lower === "cookie" || lower === "set-cookie") {
        this.redactedCount++;
        const cookieNames = valStr
          .split(/;/)
          .map((part) => part.trim().split("=")[0]?.trim())
          .filter((name) => name && !/^(path|domain|expires|max-age|samesite|secure|httponly)$/i.test(name));
        for (const cName of cookieNames.slice(0, 8)) {
          if (cName) {
            this.recordAuth({ kind: "cookie_session", headerOrCookieName: cName, observedOnOrigin: origin });
          }
        }
        clean[rawKey] = cookieNames.length
          ? cookieNames.map((n) => `${n}=<REDACTED_COOKIE>`).join("; ")
          : "<REDACTED_COOKIE>";
      } else if (lower.includes("csrf") || lower.includes("xsrf")) {
        this.redactedCount++;
        this.recordAuth({ kind: "csrf_header", headerOrCookieName: rawKey, observedOnOrigin: origin });
        clean[rawKey] = "<REDACTED_CSRF_TOKEN>";
      } else if (SENSITIVE_HEADER_NAMES.has(lower) || /(api[-_]?key|secret|token)/i.test(lower)) {
        this.redactedCount++;
        this.recordAuth({ kind: "api_key_header", headerOrCookieName: rawKey, observedOnOrigin: origin });
        clean[rawKey] = "<REDACTED_API_KEY>";
      } else {
        clean[rawKey] = this.redactString(valStr);
      }
    }
    return clean;
  }

  public redactJsonValue(val: unknown, depth = 0): unknown {
    if (depth > 24) return "[MaxDepth]";
    if (val === null || val === undefined) return val;
    if (typeof val === "string") {
      return this.redactString(val);
    }
    if (typeof val !== "object") {
      return val;
    }
    if (Array.isArray(val)) {
      return val.map((item) => this.redactJsonValue(item, depth + 1));
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (SENSITIVE_JSON_KEY_RE.test(k) && v !== null && v !== undefined && v !== "") {
        this.redactedCount++;
        out[k] = "<REDACTED_SECRET_FIELD>";
      } else {
        out[k] = this.redactJsonValue(v, depth + 1);
      }
    }
    return out;
  }

  public redactBodyText(body: string | undefined, mimeType = ""): string | undefined {
    if (body === undefined || body === null) return undefined;
    if (!body) return body;
    const trimmed = body.trim();
    if (
      mimeType.includes("json") ||
      trimmed.startsWith("{") ||
      trimmed.startsWith("[")
    ) {
      try {
        const parsed = JSON.parse(body);
        return JSON.stringify(this.redactJsonValue(parsed));
      } catch {
        return this.redactString(body);
      }
    }
    if (mimeType.includes("x-www-form-urlencoded")) {
      try {
        const params = new URLSearchParams(body);
        for (const [k, v] of Array.from(params.entries())) {
          if ((SENSITIVE_JSON_KEY_RE.test(k) || SENSITIVE_QUERY_KEY_RE.test(k)) && v) {
            params.set(k, "<REDACTED_FORM_SECRET>");
            this.redactedCount++;
          } else {
            params.set(k, this.redactString(v));
          }
        }
        return params.toString();
      } catch {
        return this.redactString(body);
      }
    }
    return this.redactString(body);
  }

  public static findUnredactedLeaks(text: string): string[] {
    const leaks: string[] = [];
    if (!text) return leaks;
    JWT_RE.lastIndex = 0;
    KNOWN_TOKEN_PREFIX_RE.lastIndex = 0;
    const jwtMatches = text.match(JWT_RE);
    if (jwtMatches) leaks.push(...jwtMatches.slice(0, 5));
    const secretMatches = text.match(KNOWN_TOKEN_PREFIX_RE);
    if (secretMatches) leaks.push(...secretMatches.slice(0, 5));
    return leaks;
  }
}
