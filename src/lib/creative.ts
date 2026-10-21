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

export function styleLead(style: VisualStyle): string {
  if (style === "illustration") {
    return "Clean commercial microstock illustration, not a photograph, of one coherent scene.";
  }
  if (style === "render3d") {
    return "Polished commercial 3D studio render, not a photograph, of one coherent scene.";
  }
  return "Photorealistic commercial microstock photograph of one coherent scene.";
}

export function peopleClause(people: People): string {
  if (people === "none") {
    return "No people, no faces, no hands, and no body parts. Objects and spaces only.";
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
    /\b(child|children|person|people|man|woman|men|women|family|families|couple|hand|hands|face|faces|boy|girl|baby|babies|crowd|carolers)\b/i.test(
      scene,
    )
  ) {
    return `A ${theme} arrangement of objects and spaces only, with nobody present`;
  }
  return scene;
}

export function creativeCamera(controls: CreativeControls, index: number): { light: string; framing: string } {
  return {
    light: controls.lighting === "auto" ? AUTO_LIGHTS[index % AUTO_LIGHTS.length]! : LIGHT_CLAUSE[controls.lighting],
    framing: controls.framing === "auto" ? AUTO_FRAMES[index % AUTO_FRAMES.length]! : FRAME_CLAUSE[controls.framing],
  };
}

export function creativeStyle(controls: CreativeControls): Style {
  return controls.visualStyle;
}

/** Instructions appended to the scene planner and the vision review. */
export function creativeRules(controls: CreativeControls): string[] {
  const rules = [
    controls.visualStyle === "illustration"
      ? "The picture is a clean commercial illustration, not a photograph."
      : controls.visualStyle === "render3d"
        ? "The picture is a polished 3D studio render, not a photograph."
        : "The picture is a photorealistic commercial photograph.",
    controls.lighting === "auto" ? "" : `Lighting is ${LIGHT_CLAUSE[controls.lighting]}.`,
    controls.framing === "auto" ? "" : `Framing is ${FRAME_CLAUSE[controls.framing]}.`,
    peopleClause(controls.people),
    copyClause(controls.copySpace),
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
