import { depictsPeople } from "./people-variety";

export const BACKGROUND_CHOICES = ["auto", "scene", "white", "black"] as const;
export type Background = (typeof BACKGROUND_CHOICES)[number];
export type ResolvedBackground = Exclude<Background, "auto">;
export const BACKGROUND_LABEL: Record<Background, string> = {
  auto: "Auto", scene: "In a setting", white: "Isolated on white", black: "Isolated on black",
};

export function parseBackground(value: unknown, fallback: Background = "auto"): Background {
  return typeof value === "string" && (BACKGROUND_CHOICES as readonly string[]).includes(value) ? value as Background : fallback;
}

export function backgroundClause(background: Background | undefined): string {
  return background === "white" ? "Isolated on pure white, shadowless background."
    : background === "black" ? "Isolated on a seamless black background." : "";
}

export function backgroundRules(background: Background | undefined): string {
  if (background === "white" || background === "black") {
    return `Background: ${background === "white" ? "isolated on pure white, shadowless background with even diffuse studio lighting; omit cast shadows, gray halos, gradients and horizon lines" : "isolated on a seamless black background"}. Include "cutout" for the isolated subject, preserving the selected visual style. Describe a recognizable category subject with only essential props; omit rooms, streets and landscapes. Keep the selected pose, style and copy space compatible with this studio setting.`;
  }
  if (background === "scene") return "Background: keep a natural setting that belongs to the scene; do not isolate the subject on a plain studio backdrop.";
  return "Background Auto: retain the setting whenever it helps define the category or activity. A standalone subject may use a simple studio background; do not add unrelated environments.";
}

/** Auto only isolates genuinely standalone subjects, never an environment-dependent scene. */
export function canIsolateScene(scene: string, theme: string): boolean {
  if (/office|meeting|remote work|school|university|interior|living room|kitchen|bedroom|bathroom|restaurant|beach|sea\b|mountain|forest|lake|garden|city|street|airport|hotel|library|farming|camping|travel|landscape|wedding|party|picnic|market|shop\b/i.test(theme)) return false;
  if (/\b(in|inside|outside|at|beside|near|around|under|behind|on|against|through|along|room|street|landscape|forest|table|desk|floor|wall|market|meeting|family|group|team|couple|cooking|typing|examining|teaching|working)\b/i.test(scene)) return false;
  return depictsPeople(scene) || /\b(dog|cat|puppy|kitten|animal|bird|flower|bouquet|apple|orange|fruit|vegetable|bread|cake|pastry|food|coffee|cup|mug|bottle|glass|gift|present|bauble|wreath|ornament|tree|toy|figurine|shoe|bag|phone|smartphone|computer|laptop|headphones|guitar|texture|background)s?\b/i.test(scene);
}

export function resolveBackground(
  mode: Background | undefined, scene: string, theme: string,
  random: () => number = Math.random, exactCustom = false,
): ResolvedBackground {
  if (mode === "white" || mode === "black" || mode === "scene") return mode;
  const described = scene.match(/\b(?:isolated on (?:a )?(?:seamless |pure )?|(?:plain|seamless) )(white|black)(?:,? shadowless)? background\b/i)?.[1];
  if (described) return described.toLowerCase() as ResolvedBackground;
  if (exactCustom || !canIsolateScene(scene, theme)) return "scene";
  const roll = random();
  return roll < 0.2 ? "white" : roll < 0.3 ? "black" : "scene";
}
