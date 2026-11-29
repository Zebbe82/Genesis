import type { QaCostSummary } from "./qa-costs";

export type LabProfile = { id: string; label: string; model: string; effort: "low" | "medium" };

export const LAB_PROFILES: readonly LabProfile[] = [
  { id: "carbon-low", label: "Carbon", model: "google/gemini-4-carbon", effort: "low" },
  { id: "carbon-medium", label: "Carbon", model: "google/gemini-4-carbon", effort: "medium" },
  { id: "astra-low", label: "Astra 6.2", model: "openai/gpt-6.2-astra", effort: "low" },
  { id: "astra-medium", label: "Astra 6.2", model: "openai/gpt-6.2-astra", effort: "medium" },
  { id: "neon-medium", label: "Gemini 4 Neon", model: "google/gemini-4-neon", effort: "medium" },
  { id: "sol-medium", label: "Sol 6.2", model: "openai/gpt-6.2-sol", effort: "medium" },
];

export type LabResult = { imageId: string; verdict: "pending" | "working" | "keep" | "reject" | "error"; reason: string };
export type LabRunView = {
  id: string; profileId: string; status: "running" | "done" | "interrupted";
  startedAt: string; finishedAt: string | null; costs: QaCostSummary; results: LabResult[];
};
export type LabView = {
  ready: boolean; images: {id: string; slotIndex: number}[]; profiles: readonly LabProfile[]; runs: LabRunView[];
};
