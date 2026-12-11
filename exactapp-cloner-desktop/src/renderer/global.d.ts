import type { ExactAppStudioBridge } from "../preload";

declare global {
  interface Window {
    exactAppStudio: ExactAppStudioBridge;
  }
}

export {};
