export type StockTheme = {
  it: string;
  en: string;
};

/** Curated microstock themes. Personalizzato is appended by themeChoices(). */
export const STOCK_THEMES: readonly StockTheme[] = [
  { it: "Natale", en: "Christmas" },
  { it: "Famiglia", en: "family" },
  { it: "Bambini", en: "children" },
  { it: "Neonato", en: "a newborn baby" },
  { it: "Coppia", en: "a couple" },
  { it: "Amici", en: "friends" },
  { it: "Anziani", en: "older adults" },
  { it: "Ufficio", en: "the office" },
  { it: "Riunione", en: "a business meeting" },
  { it: "Lavoro da remoto", en: "remote work" },
  { it: "Scuola", en: "school" },
  { it: "Università", en: "a university" },
  { it: "Casa", en: "a home interior" },
  { it: "Soggiorno", en: "a living room" },
  { it: "Cucina", en: "the kitchen" },
  { it: "Camera da letto", en: "a bedroom" },
  { it: "Bagno", en: "a bathroom" },
  { it: "Cibo", en: "food" },
  { it: "Caffè", en: "coffee" },
  { it: "Colazione", en: "breakfast" },
  { it: "Ristorante", en: "a restaurant" },
  { it: "Vino", en: "wine" },
  { it: "Frutta", en: "fruit" },
  { it: "Verdura", en: "vegetables" },
  { it: "Pane", en: "bread" },
  { it: "Picnic", en: "a picnic" },
  { it: "Spiaggia", en: "the beach" },
  { it: "Mare", en: "the sea" },
  { it: "Montagna", en: "the mountains" },
  { it: "Foresta", en: "a forest" },
  { it: "Lago", en: "a lake" },
  { it: "Giardino", en: "a garden" },
  { it: "Fiori", en: "flowers" },
  { it: "Primavera", en: "spring" },
  { it: "Estate", en: "summer" },
  { it: "Autunno", en: "autumn" },
  { it: "Inverno", en: "winter" },
  { it: "Neve", en: "snow" },
  { it: "Pioggia", en: "rain" },
  { it: "Alba", en: "sunrise" },
  { it: "Tramonto", en: "sunset" },
  { it: "Città", en: "the city" },
  { it: "Strada", en: "a city street" },
  { it: "Viaggio", en: "travel" },
  { it: "Aeroporto", en: "an airport" },
  { it: "Hotel", en: "a hotel" },
  { it: "Treno", en: "a train" },
  { it: "Auto", en: "a car" },
  { it: "Bicicletta", en: "a bicycle" },
  { it: "Sport", en: "sport" },
  { it: "Fitness", en: "fitness" },
  { it: "Yoga", en: "yoga" },
  { it: "Corsa", en: "running" },
  { it: "Sci", en: "skiing" },
  { it: "Campeggio", en: "camping" },
  { it: "Salute", en: "health" },
  { it: "Medico", en: "a doctor" },
  { it: "Tecnologia", en: "technology" },
  { it: "Computer", en: "a computer" },
  { it: "Smartphone", en: "a smartphone" },
  { it: "Cane", en: "a dog" },
  { it: "Gatto", en: "a cat" },
  { it: "Animali", en: "animals" },
  { it: "Matrimonio", en: "a wedding" },
  { it: "Compleanno", en: "a birthday" },
  { it: "Festa", en: "a party" },
  { it: "Halloween", en: "Halloween" },
  { it: "Pasqua", en: "Easter" },
  { it: "San Valentino", en: "Valentine's Day" },
  { it: "Shopping", en: "shopping" },
  { it: "Moda", en: "fashion" },
  { it: "Bellezza", en: "beauty" },
  { it: "Mercato", en: "a market" },
  { it: "Negozio", en: "a shop" },
  { it: "Agricoltura", en: "farming" },
  { it: "Natura", en: "nature" },
  { it: "Ecologia", en: "ecology" },
  { it: "Musica", en: "music" },
  { it: "Lettura", en: "reading" },
  { it: "Biblioteca", en: "a library" },
  { it: "Arte", en: "art" },
  { it: "Texture", en: "a material texture" },
  { it: "Sfondo", en: "an empty background with copy space" },
  { it: "Illustrazioni e vettori", en: "illustrations and vectors" },
] as const;

const ILLUSTRATION_THEME = "Illustrazioni e vettori";

/** Photos, unless the user picked the illustration theme or asked for one. */
export function wantsIllustration(themeIt: string, customPrompt: string): boolean {
  if (themeIt === ILLUSTRATION_THEME) return true;
  return /illustraz|vettori|vettoriale|\bvector\b|\billustration\b/i.test(customPrompt);
}

export const CUSTOM_THEME = "Personalizzato";

export function themeChoices(): StockTheme[] {
  return [...STOCK_THEMES, { it: CUSTOM_THEME, en: "" }];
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
} {
  const subject = lottoSubject(input.themeIt, input.customPrompt);
  const known = STOCK_THEMES.find((theme) => theme.it === input.themeIt);
  const illustration = input.illustration ?? wantsIllustration(input.themeIt, input.customPrompt);
  return {
    themeIt: subject,
    themeEn: input.themeIt === CUSTOM_THEME ? subject : known?.en || subject,
    photoCount: illustration ? 0 : input.targetCount,
    illustrationCount: illustration ? input.targetCount : 0,
    ratios: [{ ratio: input.ratio, count: input.targetCount }],
    frames: false,
    centralCopyspace: false,
    noText: true,
    notes: [],
  };
}
