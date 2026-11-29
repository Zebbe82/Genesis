export type KeywordingOptions = {
  minKeywords: number;
  maxKeywords: number;
  titleMode: 0 | 1 | 2;
  descriptionLength: 0 | 1 | 2;
  compoundKeywords: boolean;
  excludeKeywords: string;
  avoidBrands: boolean;
  lowercase: boolean;
  convertSpecialChars: boolean;
};

export const MIN_KEYWORD_COUNT = 5;
export const MAX_KEYWORD_COUNT = 50;

export const DEFAULT_KEYWORDING_OPTIONS: Readonly<KeywordingOptions> = {
  minKeywords: 25,
  maxKeywords: 45,
  titleMode: 0,
  descriptionLength: 1,
  compoundKeywords: false,
  excludeKeywords: "",
  avoidBrands: true,
  lowercase: false,
  convertSpecialChars: false,
};

export function validKeywordRange(minimum: unknown, maximum: unknown): boolean {
  return typeof minimum === "number" && Number.isInteger(minimum) && minimum >= MIN_KEYWORD_COUNT &&
    typeof maximum === "number" && Number.isInteger(maximum) && maximum <= MAX_KEYWORD_COUNT && minimum <= maximum;
}

export function parseKeywordingOptions(input: unknown, fallback = DEFAULT_KEYWORDING_OPTIONS): KeywordingOptions {
  const data = input && typeof input === "object" ? input as Partial<Record<keyof KeywordingOptions, unknown>> : {};
  const minimum = data.minKeywords ?? fallback.minKeywords;
  const maximum = data.maxKeywords ?? fallback.maxKeywords;
  const validRange = validKeywordRange(minimum, maximum);
  const bool = (key: "compoundKeywords" | "avoidBrands" | "lowercase" | "convertSpecialChars") => {
    const value = data[key];
    return typeof value === "boolean" ? value : fallback[key];
  };
  const mode = (key: "titleMode" | "descriptionLength") => {
    const value = data[key];
    return value === 0 || value === 1 || value === 2 ? value : fallback[key];
  };
  return {
    minKeywords: validRange ? Number(minimum) : fallback.minKeywords,
    maxKeywords: validRange ? Number(maximum) : fallback.maxKeywords,
    titleMode: mode("titleMode"),
    descriptionLength: mode("descriptionLength"),
    compoundKeywords: bool("compoundKeywords"),
    excludeKeywords: typeof data.excludeKeywords === "string"
      ? data.excludeKeywords.split(",").map(word => word.trim()).filter(Boolean).join(", ")
      : fallback.excludeKeywords,
    avoidBrands: bool("avoidBrands"),
    lowercase: bool("lowercase"),
    convertSpecialChars: bool("convertSpecialChars"),
  };
}
