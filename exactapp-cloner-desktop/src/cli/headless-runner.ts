import path from "node:path";
import os from "node:os";
import { StudioController } from "../main/StudioController";

async function main() {
  const targetUrl = process.argv[2];
  const outZip = process.argv[3] || path.resolve(process.cwd(), "exports", `cli-clone-${Date.now()}.zip`);
  const port = Number(process.argv[4] || 9235);

  if (!targetUrl) {
    console.error("Usage: node dist/cli/headless-runner.js <url> [outputZipPath] [debugPort]");
    process.exit(1);
  }

  const projectRoot = path.resolve(__dirname, "..", "..");
  const userData = path.join(os.tmpdir(), `exactapp-cli-${port}`);
  const ctrl = new StudioController(projectRoot, userData);

  ctrl.on("compileProgress", (ev) => {
    console.log(`[${String(ev.percent).padStart(3, " ")}%] ${ev.stage}: ${ev.detail}`);
  });

  try {
    console.log(`[ExactApp CLI] Launching Chrome on port ${port} -> ${targetUrl}`);
    await ctrl.launchCleanBrowser({
      browser: "chrome",
      port,
      targetUrl,
      headless: true
    });
    await new Promise((r) => setTimeout(r, 1500));
    await ctrl.attachInspector(targetUrl);
    await new Promise((r) => setTimeout(r, 1200));

    const summary = await ctrl.compileCloneZip(outZip);
    console.log("[ExactApp CLI] Compiled clone.zip successfully:", JSON.stringify(summary, null, 2));
  } finally {
    await ctrl.shutdown();
  }
}

void main();
