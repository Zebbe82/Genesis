type PhotoKeyworderAction = "connect" | "cancel" | "disconnect";
type PhotoKeyworderResult = { connected?: true; disconnected?: true; cancelled?: true; error?: string };

export type GenesisBridge = {
  photoKeyworderAccount?: (action: PhotoKeyworderAction) => Promise<PhotoKeyworderResult | undefined>;
  folderCulling?: (input: { action: string; id?: string; mode?: string; page?: number; itemId?: string }) => Promise<unknown>;
  pickFolder: () => Promise<string | null>;
  openFolder: (folder: string) => Promise<boolean>;
  connectMidjourney?: () => Promise<"connected" | "opened" | "busy">;
  logoutMidjourney?: () => Promise<"logged-out" | "busy">;
  showMidjourney?: () => Promise<boolean>;
};

export function genesisBridge(): GenesisBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (window as Window & { genesis?: GenesisBridge }).genesis;
  if (!bridge || typeof bridge.pickFolder !== "function" || typeof bridge.openFolder !== "function") {
    return null;
  }
  return bridge;
}
