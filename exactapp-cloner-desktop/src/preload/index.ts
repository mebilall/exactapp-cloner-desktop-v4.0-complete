import { contextBridge, ipcRenderer } from "electron";
import type {
  BrowserChoice,
  CompileProgressEvent,
  CompileResultSummary,
  StudioLiveState
} from "../shared/types";

export interface ExactAppStudioBridge {
  getState: () => Promise<StudioLiveState>;
  refreshToolchain: () => Promise<StudioLiveState>;
  launchCleanBrowser: (args: {
    browser: BrowserChoice;
    port: number;
    targetUrl: string;
  }) => Promise<StudioLiveState>;
  attachInspector: (preferredUrl?: string, debugPort?: number) => Promise<StudioLiveState>;
  softReloadBoot: () => Promise<StudioLiveState>;
  startSlice: (name: string) => Promise<StudioLiveState>;
  pinPopover: (label?: string) => Promise<{ pinned: boolean; state: StudioLiveState }>;
  stopSlice: () => Promise<StudioLiveState>;
  deleteSlice: (sliceId: string) => Promise<StudioLiveState>;
  refreshGaps: () => Promise<StudioLiveState>;
  compileCloneZip: () => Promise<CompileResultSummary | null>;
  revealInExplorer: (targetPath: string) => Promise<void>;
  onStateChange: (cb: (state: StudioLiveState) => void) => () => void;
  onCompileProgress: (cb: (ev: CompileProgressEvent) => void) => () => void;
}

const api: ExactAppStudioBridge = {
  getState: () => ipcRenderer.invoke("studio:getState"),
  refreshToolchain: () => ipcRenderer.invoke("studio:refreshToolchain"),
  launchCleanBrowser: (args) => ipcRenderer.invoke("studio:launchCleanBrowser", args),
  attachInspector: (preferredUrl, debugPort) =>
    ipcRenderer.invoke("studio:attachInspector", preferredUrl, debugPort),
  softReloadBoot: () => ipcRenderer.invoke("studio:softReloadBoot"),
  startSlice: (name) => ipcRenderer.invoke("studio:startSlice", name),
  pinPopover: (label) => ipcRenderer.invoke("studio:pinPopover", label),
  stopSlice: () => ipcRenderer.invoke("studio:stopSlice"),
  deleteSlice: (sliceId) => ipcRenderer.invoke("studio:deleteSlice", sliceId),
  refreshGaps: () => ipcRenderer.invoke("studio:refreshGaps"),
  compileCloneZip: () => ipcRenderer.invoke("studio:compileCloneZip"),
  revealInExplorer: (targetPath) => ipcRenderer.invoke("studio:revealInExplorer", targetPath),
  onStateChange: (cb) => {
    const listener = (_ev: unknown, state: StudioLiveState) => cb(state);
    ipcRenderer.on("studio:state", listener);
    return () => ipcRenderer.removeListener("studio:state", listener);
  },
  onCompileProgress: (cb) => {
    const listener = (_ev: unknown, ev: CompileProgressEvent) => cb(ev);
    ipcRenderer.on("studio:compileProgress", listener);
    return () => ipcRenderer.removeListener("studio:compileProgress", listener);
  }
};

contextBridge.exposeInMainWorld("exactAppStudio", api);
