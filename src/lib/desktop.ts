export type GenesisBridge = {
  pickFolder: () => Promise<string | null>;
  openFolder: (folder: string) => Promise<boolean>;
  connectMidjourney?: () => Promise<boolean>;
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
