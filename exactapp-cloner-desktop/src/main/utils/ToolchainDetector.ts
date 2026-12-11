import fs from "node:fs";
import path from "node:path";

export interface ToolchainStatus {
  chromePath: string | null;
  edgePath: string | null;
  wabtBinDir: string | null;
  wasmObjdumpPath: string | null;
  wasm2watPath: string | null;
  wasmEngineLabel: string;
}

function getChromeCandidates(): string[] {
  if (process.platform === "win32") {
    return [
      process.env.CHROME_PATH || "",
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
      path.join(process.env.LOCALAPPDATA || "", "Google\\Chrome\\Application\\chrome.exe"),
      path.join(process.env.LOCALAPPDATA || "", "Chromium\\Application\\chrome.exe"),
      "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe"
    ].filter(Boolean);
  }
  if (process.platform === "darwin") {
    return [
      process.env.CHROME_PATH || "",
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"
    ].filter(Boolean);
  }
  return [
    process.env.CHROME_PATH || "",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/snap/bin/chromium"
  ].filter(Boolean);
}

function getEdgeCandidates(): string[] {
  if (process.platform === "win32") {
    return [
      process.env.EDGE_PATH || "",
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
      path.join(process.env.LOCALAPPDATA || "", "Microsoft\\Edge\\Application\\msedge.exe")
    ].filter(Boolean);
  }
  if (process.platform === "darwin") {
    return [
      process.env.EDGE_PATH || "",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"
    ].filter(Boolean);
  }
  return [
    process.env.EDGE_PATH || "",
    "/usr/bin/microsoft-edge",
    "/usr/bin/microsoft-edge-stable"
  ].filter(Boolean);
}

export function detectToolchain(projectRoot: string): ToolchainStatus {
  const chromePath = getChromeCandidates().find((p) => p && fs.existsSync(p)) || null;
  const edgePath = getEdgeCandidates().find((p) => p && fs.existsSync(p)) || null;

  const wabtCandidates = [
    process.env.WABT_BIN_DIRECTORY || "",
    path.join(projectRoot, "tools", "wabt", "bin"),
    path.join(process.cwd(), "tools", "wabt", "bin")
  ].filter(Boolean);

  let wabtBinDir: string | null = null;
  let wasmObjdumpPath: string | null = null;
  let wasm2watPath: string | null = null;

  const ext = process.platform === "win32" ? ".exe" : "";
  for (const dir of wabtCandidates) {
    const w2w = path.join(dir, `wasm2wat${ext}`);
    const objdump = path.join(dir, `wasm-objdump${ext}`);
    if (fs.existsSync(w2w) && fs.existsSync(objdump)) {
      wabtBinDir = dir;
      wasm2watPath = w2w;
      wasmObjdumpPath = objdump;
      break;
    }
  }

  return {
    chromePath,
    edgePath,
    wabtBinDir,
    wasmObjdumpPath,
    wasm2watPath,
    wasmEngineLabel:
      wasm2watPath && process.platform === "win32"
        ? "WABT 1.0.42 + Built-in WASM AST"
        : "Built-in Pure-TS WASM Inspector"
  };
}
