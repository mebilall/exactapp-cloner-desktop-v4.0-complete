import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const wabtRoot = path.join(projectRoot, "tools", "wabt");
const wabtBinDir = path.join(wabtRoot, "bin");
const wasmObjdumpExe = path.join(wabtBinDir, "wasm-objdump.exe");
const wasm2watExe = path.join(wabtBinDir, "wasm2wat.exe");

async function main() {
  if (fs.existsSync(wasmObjdumpExe) && fs.existsSync(wasm2watExe)) {
    const ver = execFileSync(wasm2watExe, ["--version"], { encoding: "utf8" }).trim();
    console.log(`[setup-wabt] Already installed at ${wabtBinDir} (version ${ver})`);
    return;
  }

  const downloadUrl =
    "https://github.com/WebAssembly/wabt/releases/download/1.0.42/wabt-1.0.42-windows-x64.tar.gz";

  fs.mkdirSync(wabtRoot, { recursive: true });
  const archivePath = path.join(wabtRoot, "wabt-1.0.42-windows-x64.tar.gz");

  console.log(`[setup-wabt] Downloading ${downloadUrl} via curl.exe ...`);
  execFileSync(
    "curl.exe",
    ["-L", "--retry", "4", "--retry-delay", "2", "--http1.1", "--fail", "-o", archivePath, downloadUrl],
    { stdio: "inherit" }
  );

  console.log("[setup-wabt] Extracting WABT archive via Windows tar...");
  execFileSync("tar.exe", ["-xzf", archivePath, "-C", wabtRoot, "--strip-components=1"], {
    stdio: "inherit"
  });

  try {
    fs.unlinkSync(archivePath);
  } catch {
    // ignore
  }

  if (!fs.existsSync(wasmObjdumpExe) || !fs.existsSync(wasm2watExe)) {
    throw new Error(`Extraction completed, but expected binaries were not found in ${wabtBinDir}`);
  }

  const ver = execFileSync(wasm2watExe, ["--version"], { encoding: "utf8" }).trim();
  console.log(`[setup-wabt] Verified WABT 1.0.42 binaries in ${wabtBinDir} (wasm2wat ${ver})`);
}

main().catch((err) => {
  console.error("[setup-wabt] ERROR:", err);
  process.exit(1);
});
