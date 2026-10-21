import { creativeRules, type CreativeControls } from "./creative";
import { chatText, extractJson, isOpenRouterCreditError, openRouterConfigured } from "./openrouter";
import { assembleThemeScenes } from "./theme-scenes";
import type { Brief } from "./types";

/** Fast text model for on-theme scene lists. Image models are not used here. */
export const SCENE_PLAN_MODEL = "google/gemini-3.1-flash-lite";

function readScenes(text: string): string[] {
  try {
    const parsed = extractJson(text) as { scenes?: unknown };
    if (!Array.isArray(parsed.scenes)) return [];
    return parsed.scenes
      .filter((item): item is string => typeof item === "string")
      .map((item) => item.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Asks OpenRouter for distinct commercial scenes about the theme.
 * If that call is missing or fails, the local theme bank is used.
 * A credit error is rethrown so the job does not start.
 */
export async function planThemeScenes(input: {
  brief: Brief;
  count: number;
  variety: number;
  creative?: CreativeControls;
}): Promise<string[]> {
  const themeEn = input.brief.themeEn.trim() || input.brief.themeIt.trim() || "the subject";
  const themeIt = input.brief.themeIt.trim() || themeEn;
  const variety = Number.isFinite(input.variety) ? Math.min(1, Math.max(0, input.variety)) : 1;
  const rules = input.creative ? creativeRules(input.creative).join(" ") : "";
  const drafts: string[] = [];
  const direction = input.brief.notes.map((note) => note.trim()).filter(Boolean).join(" ");
  if (direction) drafts.push(`${themeEn}. ${direction}`);

  if (openRouterConfigured() && input.count > 0) {
    try {
      const text = await chatText({
        model: SCENE_PLAN_MODEL,
        temperature: variety > 0.5 ? 0.7 : 0.2,
        timeoutMs: 45_000,
        system: `Return JSON only. No markdown. {"scenes":["one sentence","another sentence"]}
Every scene is one coherent commercial microstock picture about the requested theme.
Every scene must contain the exact theme words given by the user.
Subject, action, setting, light, and camera belong to the same moment.
Do not mix unrelated objects. Do not invent a prop that does not belong in that place.
Variety 0 means nearly the same scene. Variety 1 means different subjects, actions, settings, lights, and camera angles, all still about the theme.
${rules}`,
        user: `Theme words that must appear in every scene: ${themeEn}
Theme label: ${themeIt}
Variety: ${variety}
How many scenes: ${input.count}
Optional direction, ignored when empty: ${direction || "none"}
Creative rules: ${rules || "none"}`,
      });
      drafts.push(...readScenes(text));
    } catch (error) {
      if (isOpenRouterCreditError(error)) throw error;
    }
  }

  return assembleThemeScenes({
    themeEn,
    drafts,
    count: input.count,
    variety,
  });
}
