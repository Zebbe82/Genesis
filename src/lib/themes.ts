export type StockTheme = {
  /** English label shown in the theme menu. */
  it: string;
  en: string;
};

/** Curated microstock themes. Personalizzato is appended by themeChoices(). */
export const STOCK_THEMES: readonly StockTheme[] = [
  { it: "Christmas", en: "Christmas" },
  { it: "Family", en: "family" },
  { it: "Children", en: "children" },
  { it: "Newborn", en: "a newborn baby" },
  { it: "Couple", en: "a couple" },
  { it: "Friends", en: "friends" },
  { it: "Older Adults", en: "older adults" },
  { it: "Business & Office", en: "the office" },
  { it: "Business Meeting", en: "a business meeting" },
  { it: "Remote Work", en: "remote work" },
  { it: "School", en: "school" },
  { it: "University", en: "a university" },
  { it: "Architecture & Interiors", en: "a home interior" },
  { it: "Living Room", en: "a living room" },
  { it: "Kitchen", en: "the kitchen" },
  { it: "Bedroom", en: "a bedroom" },
  { it: "Bathroom", en: "a bathroom" },
  { it: "Food & Drink", en: "food" },
  { it: "Coffee", en: "coffee" },
  { it: "Breakfast", en: "breakfast" },
  { it: "Restaurant", en: "a restaurant" },
  { it: "Wine", en: "wine" },
  { it: "Fruit", en: "fruit" },
  { it: "Vegetables", en: "vegetables" },
  { it: "Bread", en: "bread" },
  { it: "Picnic", en: "a picnic" },
  { it: "Beach", en: "the beach" },
  { it: "Sea", en: "the sea" },
  { it: "Mountains", en: "the mountains" },
  { it: "Forest", en: "a forest" },
  { it: "Lake", en: "a lake" },
  { it: "Garden", en: "a garden" },
  { it: "Flowers", en: "flowers" },
  { it: "Spring", en: "spring" },
  { it: "Summer", en: "summer" },
  { it: "Autumn", en: "autumn" },
  { it: "Winter", en: "winter" },
  { it: "Snow", en: "snow" },
  { it: "Rain", en: "rain" },
  { it: "Sunrise", en: "sunrise" },
  { it: "Sunset", en: "sunset" },
  { it: "City", en: "the city" },
  { it: "City Street", en: "a city street" },
  { it: "Travel & Nature", en: "travel" },
  { it: "Airport", en: "an airport" },
  { it: "Hotel", en: "a hotel" },
  { it: "Train", en: "a train" },
  { it: "Car", en: "a car" },
  { it: "Bicycle", en: "a bicycle" },
  { it: "Sport", en: "sport" },
  { it: "Wellness & Lifestyle", en: "fitness" },
  { it: "Yoga", en: "yoga" },
  { it: "Running", en: "running" },
  { it: "Skiing", en: "skiing" },
  { it: "Camping", en: "camping" },
  { it: "Health", en: "health" },
  { it: "Doctor", en: "a doctor" },
  { it: "Technology & AI", en: "technology" },
  { it: "Computer", en: "a computer" },
  { it: "Smartphone", en: "a smartphone" },
  { it: "Dog", en: "a dog" },
  { it: "Cat", en: "a cat" },
  { it: "Animals", en: "animals" },
  { it: "Wedding", en: "a wedding" },
  { it: "Birthday", en: "a birthday" },
  { it: "Party", en: "a party" },
  { it: "Halloween", en: "Halloween" },
  { it: "Easter", en: "Easter" },
  { it: "Valentine's Day", en: "Valentine's Day" },
  { it: "Shopping", en: "shopping" },
  { it: "Fashion", en: "fashion" },
  { it: "Beauty", en: "beauty" },
  { it: "Market", en: "a market" },
  { it: "Shop", en: "a shop" },
  { it: "Farming", en: "farming" },
  { it: "Nature", en: "nature" },
  { it: "Ecology", en: "ecology" },
  { it: "Music", en: "music" },
  { it: "Reading", en: "reading" },
  { it: "Library", en: "a library" },
  { it: "Art", en: "art" },
  { it: "Texture", en: "a material texture" },
  { it: "Background", en: "an empty background with copy space" },
  { it: "Illustrations & Vectors", en: "illustrations and vectors" },
] as const;

const ILLUSTRATION_THEME = "Illustrations & Vectors";

/** Photos, unless the user picked the illustration theme or asked for one. */
export function wantsIllustration(themeIt: string, customPrompt: string): boolean {
  if (themeIt === ILLUSTRATION_THEME) return true;
  return /illustraz|vettori|vettoriale|\bvector\b|\billustration\b|\brender\b/i.test(customPrompt);
}

export const CUSTOM_THEME = "Custom Theme / Prompt";

/** Custom stays first. Every preset theme follows in A–Z order by its English label. */
export function themeChoices(): StockTheme[] {
  const sorted = [...STOCK_THEMES].sort((left, right) => left.it.localeCompare(right.it, "en"));
  return [{ it: CUSTOM_THEME, en: "" }, ...sorted];
}

/** The subject sent to the planner. Never wraps the theme in an order sentence. */
export function lottoSubject(themeIt: string, customPrompt: string): string {
  if (themeIt === CUSTOM_THEME) return customPrompt.trim();
  return themeIt.trim();
}

/** Brief built from the form. One ratio, one style, no order sentence. */
export function stockBrief(input: {
  themeIt: string;
  customPrompt: string;
  targetCount: number;
  ratio: string;
  illustration?: boolean;
  visualStyle?: "photo" | "illustration" | "render3d";
}): {
  themeIt: string;
  themeEn: string;
  photoCount: number;
  illustrationCount: number;
  ratios: { ratio: string; count: number }[];
  frames: false;
  centralCopyspace: false;
  noText: true;
  notes: string[];
  baseSubject: string;
} {
  const subject = lottoSubject(input.themeIt, input.customPrompt);
  const known = STOCK_THEMES.find((theme) => theme.it === input.themeIt);
  const visualStyle =
    input.visualStyle ??
    (input.illustration || wantsIllustration(input.themeIt, input.customPrompt)
      ? "illustration"
      : "photo");
  const customText = input.customPrompt.trim();
  const direction = customText;
  const nonPhoto = visualStyle === "illustration" || visualStyle === "render3d";
  const baseSubject = input.themeIt === CUSTOM_THEME ? "" : known?.en || subject;
  const themeEn =
    input.themeIt === CUSTOM_THEME
      ? subject
      : customText
        ? `${baseSubject} — ${customText}`
        : baseSubject;
  return {
    themeIt: subject,
    themeEn,
    photoCount: nonPhoto ? 0 : input.targetCount,
    illustrationCount: nonPhoto ? input.targetCount : 0,
    ratios: [{ ratio: input.ratio, count: input.targetCount }],
    frames: false,
    centralCopyspace: false,
    noText: true,
    notes: direction ? [direction] : [],
    baseSubject,
  };
}

/**
 * Subject and role that every scene must keep.
 * A catalog theme plus a custom prompt stays combined, for example "a cat — chef".
 * Empty for a plain catalog theme.
 */
export function coreSubject(brief: { notes: readonly string[]; themeEn?: string }): string {
  const notes = brief.notes.map((note) => note.trim()).filter(Boolean).join(" ").trim();
  const themeEn = (brief.themeEn ?? "").trim();
  if (!notes) return "";
  if (!themeEn || themeEn.toLowerCase() === notes.toLowerCase()) return notes;
  if (themeEn.toLowerCase().includes(notes.toLowerCase())) return themeEn;
  return `${themeEn} — ${notes}`;
}

/** Short category subject for the judge. Never the generation prompt. */
export function categorySubject(brief: {
  baseSubject?: string;
  themeEn?: string;
  notes?: readonly string[];
}): string {
  if (typeof brief.baseSubject === "string") return brief.baseSubject.trim();
  const theme = (brief.themeEn ?? "").trim();
  const notes = (brief.notes ?? []).map((note) => note.trim()).filter(Boolean).join(" ");
  if (!notes) return theme;
  const parts = theme.split(/\s+[—–-]\s+/);
  if (parts.length > 1) return parts[0]?.trim() ?? "";
  return "";
}
