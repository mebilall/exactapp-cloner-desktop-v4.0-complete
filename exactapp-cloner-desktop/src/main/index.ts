import path from "node:path";
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { StudioController } from "./StudioController";
import type { BrowserChoice } from "../shared/types";

let mainWindow: BrowserWindow | null = null;
let controller: StudioController | null = null;

function resolveProjectRoot(): string {
  return path.resolve(__dirname, "..", "..");
}

function broadcastToMainWindow(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function createMainWindow(): void {
  const preloadPath = path.join(__dirname, "..", "preload", "index.js");
  mainWindow = new BrowserWindow({
    width: 1420,
    height: 900,
    minWidth: 1080,
    minHeight: 720,
    backgroundColor: "#090b10",
    title: "ExactApp Cloner Desktop v4.0 — Multi-Frame Visual Editor, Canvas & Full-Stack Studio",
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  const htmlFile = path.join(__dirname, "..", "renderer", "index.html");
  void mainWindow.loadFile(htmlFile);

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function registerIpcHandlers(ctrl: StudioController): void {
  ipcMain.handle("studio:getState", () => ctrl.getState());
  ipcMain.handle("studio:refreshToolchain", () => {
    ctrl.refreshToolchain();
    return ctrl.getState();
  });

  ipcMain.handle(
    "studio:launchCleanBrowser",
    async (_ev, args: { browser: BrowserChoice; port: number; targetUrl: string }) => {
      return await ctrl.launchCleanBrowser(args);
    }
  );

  ipcMain.handle(
    "studio:attachInspector",
    async (_ev, preferredUrl?: string, debugPort?: number) => {
      return await ctrl.attachInspector(preferredUrl, debugPort);
    }
  );

  ipcMain.handle("studio:softReloadBoot", async () => {
    return await ctrl.softReloadBootCapture();
  });

  ipcMain.handle("studio:startSlice", async (_ev, name: string) => {
    return await ctrl.startFeatureSlice(name);
  });

  ipcMain.handle("studio:pinPopover", async (_ev, label?: string) => {
    return await ctrl.pinActivePopover(label);
  });

  ipcMain.handle("studio:stopSlice", async () => {
    return await ctrl.stopFeatureSlice();
  });

  ipcMain.handle("studio:deleteSlice", (_ev, sliceId: string) => {
    return ctrl.deleteSlice(sliceId);
  });

  ipcMain.handle("studio:refreshGaps", async () => {
    return await ctrl.refreshCoverageGaps();
  });

  ipcMain.handle("studio:compileCloneZip", async () => {
    const defaultName = `clone-${new Date().toISOString().replace(/[:.]/g, "-")}.zip`;
    let chosenPath = path.join(resolveProjectRoot(), "exports", defaultName);

    if (mainWindow && !mainWindow.isDestroyed()) {
      const saveRes = await dialog.showSaveDialog(mainWindow, {
        title: "Export AI-Agent Reconstruction Bundle (clone.zip)",
        defaultPath: chosenPath,
        filters: [{ name: "ZIP Archive", extensions: ["zip"] }]
      });
      if (saveRes.canceled || !saveRes.filePath) {
        return null;
      }
      chosenPath = saveRes.filePath;
    }

    return await ctrl.compileCloneZip(chosenPath);
  });

  ipcMain.handle("studio:revealInExplorer", (_ev, targetPath: string) => {
    if (targetPath) {
      shell.showItemInFolder(targetPath);
    }
  });
}

void app.whenReady().then(() => {
  const projectRoot = resolveProjectRoot();
  const userDataDir = path.join(app.getPath("userData"), "sessions");
  controller = new StudioController(projectRoot, userDataDir);

  controller.on("state", (state) => broadcastToMainWindow("studio:state", state));
  controller.on("compileProgress", (ev) => broadcastToMainWindow("studio:compileProgress", ev));

  registerIpcHandlers(controller);
  createMainWindow();
});

app.on("window-all-closed", () => {
  void controller?.shutdown().finally(() => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });
});
