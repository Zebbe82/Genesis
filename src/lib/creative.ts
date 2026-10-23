import type { Style } from "./types";

export const VISUAL_STYLES = ["photo", "illustration", "render3d"] as const;
export type VisualStyle = (typeof VISUAL_STYLES)[number];

export const LIGHTING_CHOICES = ["auto", "soft", "dramatic", "golden", "studio", "neon"] as const;
export type Lighting = (typeof LIGHTING_CHOICES)[number];

export const FRAMING_CHOICES = ["auto", "closeup", "medium", "wide", "flatlay"] as const;
export type Framing = (typeof FRAMING_CHOICES)[number];

export const PEOPLE_CHOICES = ["auto", "none", "with"] as const;
export type People = (typeof PEOPLE_CHOICES)[number];

export const COPY_SPACE_CHOICES = ["auto", "side", "centered"] as const;
export type CopySpace = (typeof COPY_SPACE_CHOICES)[number];

export type CreativeControls = {
  visualStyle: VisualStyle;
  lighting: Lighting;
  framing: Framing;
  people: People;
  copySpace: CopySpace;
};

export const DEFAULT_CREATIVE: CreativeControls = {
  visualStyle: "photo",
  lighting: "auto",
  framing: "auto",
  people: "auto",
  copySpace: "auto",
};

export const VISUAL_STYLE_LABEL: Record<VisualStyle, string> = {
  photo: "Realistic Photo",
  illustration: "Illustration",
  render3d: "3D Render",
};

export const LIGHTING_LABEL: Record<Lighting, string> = {
  auto: "Auto",
  soft: "Soft Natural",
  dramatic: "Dramatic (Chiaroscuro)",
  golden: "Golden Hour",
  studio: "Commercial Studio",
  neon: "Night & Neon",
};

export const FRAMING_LABEL: Record<Framing, string> = {
  auto: "Auto",
  closeup: "Close-up",
  medium: "Medium Shot",
  wide: "Wide Shot",
  flatlay: "Flat Lay (Top-down)",
};

export const PEOPLE_LABEL: Record<People, string> = {
  auto: "Auto",
  none: "No People (objects & spaces only)",
  with: "With People",
};

export const COPY_SPACE_LABEL: Record<CopySpace, string> = {
  auto: "Auto",
  side: "Side Copy Space (for banners)",
  centered: "Centered Subject",
};

const LIGHT_CLAUSE: Record<Exclude<Lighting, "auto">, string> = {
  soft: "soft natural light",
  dramatic: "dramatic chiaroscuro lighting",
  golden: "golden hour light",
  studio: "commercial studio lighting",
  neon: "night lighting with neon",
};

/** Food stays commercially appetizing unless the user asked for decay. */
export const FRESH_FOOD_LINE =
  "fresh, healthy, appetizing food — never rotten, spoiled, moldy, or wilted";

/** Dramatic food light. Chiaroscuro reads as decay to image models. */
export const FOOD_DRAMATIC_LIGHT =
  "dramatic studio rim lighting with rich contrast highlighting fresh, appetizing textures";

const FOOD_WORD =
  /\b(food|foods|drink|drinks|beverage|beverages|produce|culinary|cuisine|meal|meals|dish|dishes|chef|breakfast|lunch|dinner|snack|snacks|fruit|fruits|vegetable|vegetables|dessert|pastry|pastries|bread|pasta|sushi|pizza|salad|coffee|tea|wine|juice|appetizer|baking)\b/i;

const SPOILED_WORD = /\b(spoil(?:ed|ing)?|rotten|moldy|mouldy|decay(?:ed|ing)?|wilted|rancid|putrid)\b/i;

export function mentionsFood(text: string): boolean {
  return FOOD_WORD.test(text);
}

/** True when the user asked for decay. The freshness sentence itself does not count. */
export function requestsSpoiledFood(text: string): boolean {
  const stripped = text.replace(/never rotten, spoiled, moldy, or wilted/gi, "");
  return SPOILED_WORD.test(stripped);
}

export function foodMustStayFresh(text: string): boolean {
  return mentionsFood(text) && !requestsSpoiledFood(text);
}

export function lightClauseFor(lighting: Lighting, subject = ""): string {
  if (lighting === "auto") return "";
  if (lighting === "dramatic" && mentionsFood(subject)) return FOOD_DRAMATIC_LIGHT;
  return LIGHT_CLAUSE[lighting];
}

const FRAME_CLAUSE: Record<Exclude<Framing, "auto">, string> = {
  closeup: "close-up framing",
  medium: "medium shot",
  wide: "wide environmental shot",
  flatlay: "flat lay, shot from directly above",
};

const AUTO_LIGHTS = [
  "soft morning light",
  "warm afternoon light",
  "cool overcast light",
  "window light",
  "blue hour",
  "soft diffused studio light",
];

const AUTO_FRAMES = [
  "wide environmental framing",
  "medium framing",
  "close detail framing",
  "overhead framing",
  "low-angle framing",
  "off-center framing",
];

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

export function parseCreative(input: {
  visualStyle?: unknown;
  lighting?: unknown;
  framing?: unknown;
  people?: unknown;
  copySpace?: unknown;
} | null | undefined): CreativeControls {
  return {
    visualStyle: oneOf(input?.visualStyle, VISUAL_STYLES, "photo"),
    lighting: oneOf(input?.lighting, LIGHTING_CHOICES, "auto"),
    framing: oneOf(input?.framing, FRAMING_CHOICES, "auto"),
    people: oneOf(input?.people, PEOPLE_CHOICES, "auto"),
    copySpace: oneOf(input?.copySpace, COPY_SPACE_CHOICES, "auto"),
  };
}

export const ILLUSTRATION_LOCK =
  "2D flat vector digital illustration, stylized graphic artwork — strictly illustrated artwork only, NOT a photograph, NO photorealistic skin or camera lens.";

export const RENDER3D_LOCK =
  "3D stylized studio render, modeled 3D geometry, soft subsurface clay/studio shading — 3D render only, NOT a real-world photograph.";

const PHOTO_LANGUAGE: { pattern: RegExp; replacement: string }[] = [
  { pattern: /\bphotorealistic\b/gi, replacement: "stylized" },
  { pattern: /\bphotographs?\b/gi, replacement: "artwork" },
  { pattern: /\bphotographic\b/gi, replacement: "illustrated" },
  { pattern: /\bphotos?\b/gi, replacement: "artwork" },
  { pattern: /\bdepth of field\b/gi, replacement: "even focus" },
  { pattern: /\bDOFs?\b/gi, replacement: "" },
  { pattern: /\bbokeh\b/gi, replacement: "" },
  { pattern: /\bDSLRs?\b/gi, replacement: "" },
  { pattern: /\bcinematic lighting\b/gi, replacement: "graphic contrast" },
  { pattern: /\bnatural light\b/gi, replacement: "even color" },
  { pattern: /\bskin pores\b/gi, replacement: "" },
  { pattern: /\bcameras?\b/gi, replacement: "" },
  { pattern: /\blens(?:es)?\b/gi, replacement: "" },
];

/** Removes photographic wording from an illustration or 3D scene sentence. */
export function stripPhotoLanguage(text: string): string {
  let next = text;
  for (const rule of PHOTO_LANGUAGE) next = next.replace(rule.pattern, rule.replacement);
  return next.replace(/\s{2,}/g, " ").replace(/\s+([,.])/g, "$1").trim();
}

export function styleLead(style: VisualStyle): string {
  if (style === "illustration") return ILLUSTRATION_LOCK;
  if (style === "render3d") return RENDER3D_LOCK;
  return "Photorealistic commercial microstock photograph of one coherent scene.";
}

export function peopleClause(people: People): string {
  if (people === "none") {
    return "No people, no hands, no gloved hands, no human limbs. No faces and no body parts. Objects and spaces only.";
  }
  if (people === "with") {
    return "Include people in the scene. Keep every person fully inside the frame unless this is a deliberate close-up of the work.";
  }
  return "Keep people fully inside the frame unless this is a deliberate close-up of the work.";
}

export function copyClause(copySpace: CopySpace): string {
  if (copySpace === "side") return "Leave clear copy space on the left or the right for a banner.";
  if (copySpace === "centered") return "Keep the subject centered. Do not leave an empty banner area.";
  return "";
}

export function peopleSafeScene(scene: string, people: People, theme: string): string {
  if (people !== "none") return scene;
  if (
    /\b(child|children|person|people|man|woman|men|women|family|families|couple|hand|hands|glove|gloves|gloved|limb|limbs|face|faces|boy|girl|baby|babies|crowd|carolers|santa|biker|rider|surfer|mechanic|rockstar|bartender|smoker|character)\b/i.test(
      scene,
    )
  ) {
    return `A ${theme} arrangement of objects and spaces only, with nobody present`;
  }
  return scene;
}

export function creativeCamera(
  controls: CreativeControls,
  index: number,
  subject = "",
): { light: string; framing: string } {
  return {
    light: controls.lighting === "auto" ? AUTO_LIGHTS[index % AUTO_LIGHTS.length]! : lightClauseFor(controls.lighting, subject),
    framing: controls.framing === "auto" ? AUTO_FRAMES[index % AUTO_FRAMES.length]! : FRAME_CLAUSE[controls.framing],
  };
}

export function creativeStyle(controls: CreativeControls): Style {
  return controls.visualStyle;
}

const GRAPHIC_FRAMES = [
  "wide graphic composition",
  "medium graphic composition",
  "tight detail composition",
  "top-down composition",
  "low viewpoint composition",
  "off-center composition",
] as const;

const GRAPHIC_FRAME: Record<Exclude<Framing, "auto">, string> = {
  closeup: "tight composition on the subject",
  medium: "medium composition",
  wide: "wide composition",
  flatlay: "top-down composition",
};

/** Composition words for illustration and 3D. No camera, lens, or shot language. */
export function graphicComposition(controls: CreativeControls, index: number): string {
  if (controls.framing === "auto") return GRAPHIC_FRAMES[index % GRAPHIC_FRAMES.length] ?? GRAPHIC_FRAMES[0];
  return GRAPHIC_FRAME[controls.framing];
}

export function paletteLine(style: VisualStyle, lighting: Lighting): string {
  if (style === "render3d") {
    const tint =
      lighting === "golden"
        ? "warm golden color palette, "
        : lighting === "neon"
          ? "night neon color accents, "
          : lighting === "dramatic"
            ? "high-contrast clay shading, "
            : lighting === "soft"
              ? "soft even color, "
              : lighting === "studio"
                ? "clean studio color, "
                : "";
    return `Palette & shading: ${tint}soft subsurface clay and studio shading, modeled 3D geometry.`;
  }
  const tint =
    lighting === "golden"
      ? "warm golden flat colors, "
      : lighting === "neon"
        ? "flat neon color blocks, "
        : lighting === "dramatic"
          ? "bold high-contrast flat colors, "
          : lighting === "soft"
            ? "soft flat color, "
            : lighting === "studio"
              ? "clean commercial flat color, "
              : "";
  return `Palette & shading: ${tint}flat vector colors, crisp graphic outlines, 2D editorial illustration.`;
}

/** Instructions appended to the scene planner and the vision review. */
export function creativeRules(controls: CreativeControls, subject = ""): string[] {
  const rules = [
    controls.visualStyle === "illustration"
      ? "Every scene is a 2D flat vector digital illustration, stylized graphic artwork. Do not mention a camera, a lens, a photograph, or photographic light."
      : controls.visualStyle === "render3d"
        ? "Every scene is a 3D stylized studio render with modeled geometry. Do not mention a camera, a lens, or a real-world photograph."
        : "The picture is a photorealistic commercial photograph.",
    controls.lighting === "auto" ? "" : `Lighting is ${lightClauseFor(controls.lighting, subject)}.`,
    controls.framing === "auto" ? "" : `Framing is ${FRAME_CLAUSE[controls.framing]}.`,
    peopleClause(controls.people),
    copyClause(controls.copySpace),
    foodMustStayFresh(subject) ? `Every food, drink, produce, and culinary scene must show ${FRESH_FOOD_LINE}.` : "",
  ];
  return rules.filter(Boolean);
}

export function creativeReviewLines(controls: CreativeControls): string[] {
  const lines = [...creativeRules(controls)];
  if (controls.people === "none") {
    lines.push("Reject the image if any person, face, hand, or body part is visible.");
  }
  if (controls.people === "with") {
    lines.push("Reject the image when it clearly contains no people.");
  }
  if (controls.copySpace === "side") {
    lines.push("Reject the image when there is no open space on the left or the right for banner text.");
  }
  if (controls.copySpace === "centered") {
    lines.push("Reject the image when the subject is pushed into a corner instead of sitting near the center.");
  }
  if (controls.framing === "closeup") {
    lines.push("A close-up was requested. Do not reject a tight crop that still shows the intended subject.");
  }
  if (controls.framing === "wide" || controls.framing === "medium") {
    lines.push("Reject a head or face cut off by the frame.");
  }
  return lines;
}

export function framePixels(ratio: string, longSide: number): {
  width: number;
  height: number;
  upWidth: number;
  upHeight: number;
  megapixels: string;
} {
  const match = /^(\d{1,3}):(\d{1,3})$/.exec(ratio.trim());
  const widthPart = Number(match?.[1] ?? 3);
  const heightPart = Number(match?.[2] ?? 2);
  const side = Math.max(1, Math.round(longSide));
  const width = widthPart >= heightPart ? side : Math.max(1, Math.round((side * widthPart) / heightPart));
  const height = heightPart > widthPart ? side : Math.max(1, Math.round((side * heightPart) / widthPart));
  const upWidth = width * 4;
  const upHeight = height * 4;
  const megapixels = ((upWidth * upHeight) / 1_000_000).toFixed(1);
  return { width, height, upWidth, upHeight, megapixels };
}
