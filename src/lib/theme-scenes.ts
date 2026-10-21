import { conceptOf, conceptsConflict, type Concept } from "./concepts";

export type ThemeScene = {
  scene: string;
  framing: string;
};

const FRAMINGS = [
  "wide environmental framing",
  "medium framing",
  "close detail framing",
  "overhead framing",
  "low-angle framing",
  "off-center framing",
] as const;

/**
 * Complete Christmas scenes. Each sentence names Christmas and stays one coherent moment.
 * No detached prop is dropped into an unrelated room.
 */
const CHRISTMAS_SCENES = [
  "Gift wrapping with a red ribbon on the carpet beside a Christmas tree",
  "A family seated for a Christmas dinner toast, everyone fully in frame",
  "Someone decorating a Christmas wreath on a front door at dusk",
  "Gingerbread cookies baking on a tray for Christmas",
  "A snowy cabin exterior at dusk, lit as a Christmas holiday house",
  "A Christmas market stall with handmade decorations and warm bulbs",
  "Hot cocoa and marshmallows beside a Christmas fireplace",
  "A festive Christmas table centerpiece with candles and pine",
  "Christmas stockings hanging on a mantel",
  "Children opening Christmas presents on the floor, faces fully visible",
  "Winter forest pine branches with frost, gathered as Christmas greenery",
  "Red baubles packed in a wooden box for Christmas",
  "Mulled wine spices simmering in a saucepan for Christmas",
  "Holiday shopping bags carried along a snow-lit street at Christmas",
  "A living room where a Christmas tree is being decorated",
  "Carolers standing together on a snowy square at Christmas",
  "A red sled waiting on a front path decorated for Christmas",
  "Rolls of patterned paper and scissors ready for Christmas parcels",
  "A small nativity figurine set on a sideboard at Christmas",
  "Pine garland laid along a staircase for Christmas",
  "A Christmas star topper resting on a ladder step",
  "Candy canes standing in a ceramic jar for Christmas",
  "A snowman in a front yard wearing a scarf at Christmas",
  "A reindeer figure in a shop window dressed for Christmas",
  "A Christmas card and envelope lying on linen",
  "Lights being fastened along a roofline for Christmas",
  "A platter of roast vegetables served for Christmas dinner",
  "An advent calendar hanging on a kitchen door at Christmas",
  "A fresh fir tied to a car roof on the way home for Christmas",
  "A quiet Christmas morning with unopened parcels by the window",
];

/** Coherent scenes for any other theme. The theme is the subject, not a second random object. */
const GENERIC_PATTERNS = [
  "A family meal centered on {theme}",
  "A shop window display devoted to {theme}",
  "A person in profile spending time with {theme}, face fully visible",
  "Morning preparation of {theme} before guests arrive",
  "An outdoor path leading toward {theme}",
  "Staff presenting {theme} to one customer",
  "Children observing {theme} from a short distance, faces fully visible",
  "A shelf arranged only around {theme}",
  "Evening street activity gathered around {theme}",
  "A picnic cloth holding {theme}",
  "A kitchen counter during honest preparation of {theme}",
  "A front door welcoming guests with {theme}",
  "A market stall selling {theme}",
  "A living-room corner devoted to {theme}",
  "Linen holding nothing except {theme}",
  "A garden bed where {theme} is the planting",
  "A workstation organized around {theme}",
  "A hotel lobby moment whose subject is {theme}",
  "A classroom demonstration whose subject is {theme}",
  "A bakery counter offering {theme}",
  "A park bench scene whose subject is {theme}",
  "A rainy doorway where people wait with {theme}",
  "A sunlit studio sweep whose only subject is {theme}",
  "A neighborhood bakery queue formed for {theme}",
  "A bedside table whose only object group is {theme}",
  "A ferry deck whose view is about {theme}",
  "A library table whose reading matter is {theme}",
  "A sports field sideline whose focus is {theme}",
  "A sunrise balcony whose subject is {theme}",
  "A workshop bench whose project is {theme}",
];

function scenesFrom(lines: readonly string[]): ThemeScene[] {
  return lines.map((scene, index) => ({
    scene,
    framing: FRAMINGS[index % FRAMINGS.length] ?? FRAMINGS[0],
  }));
}

export function scenesForTheme(themeEn: string): ThemeScene[] {
  const theme = themeEn.trim() || "the subject";
  if (/^christmas$/i.test(theme)) return scenesFrom(CHRISTMAS_SCENES);
  return scenesFrom(GENERIC_PATTERNS.map((pattern) => pattern.replaceAll("{theme}", theme)));
}

function withTheme(scene: string, themeEn: string): string {
  const trimmed = scene.trim();
  if (!trimmed) return `A coherent scene about ${themeEn}`;
  if (trimmed.toLowerCase().includes(themeEn.toLowerCase())) return trimmed;
  return `${trimmed}. This is a coherent ${themeEn} scene`;
}

/** Drafts first, then on-theme templates. Near-duplicates are skipped. Never a foreign noun. */
export function assembleThemeScenes(input: {
  themeEn: string;
  drafts: readonly string[];
  count: number;
  variety: number;
  avoid?: readonly string[];
}): string[] {
  const theme = input.themeEn.trim() || "the subject";
  const variety = Number.isFinite(input.variety) ? Math.min(1, Math.max(0, input.variety)) : 1;
  const local = scenesForTheme(theme).map((item) => item.scene);
  const width = variety <= 0 ? 1 : Math.max(1, Math.round(1 + (local.length - 1) * variety));
  const candidates = [
    ...input.drafts.map((scene) => withTheme(scene, theme)),
    ...local.slice(0, width),
  ];
  const chosen: string[] = [];
  const accepted: Concept[] = (input.avoid ?? []).map((scene) => conceptOf(scene, [theme]));
  for (const candidate of candidates) {
    if (chosen.length >= input.count) break;
    const concept = conceptOf(candidate, [theme]);
    if (accepted.some((previous) => conceptsConflict(previous, concept, variety))) continue;
    chosen.push(candidate);
    accepted.push(concept);
  }
  let extra = chosen.length;
  while (chosen.length < input.count) {
    const base = chosen[extra % Math.max(chosen.length, 1)] ?? `A scene about ${theme}`;
    extra += 1;
    const again = `${base}. Another ${theme} frame ${extra}`;
    const concept = conceptOf(again, [theme]);
    if (variety > 0 && accepted.some((previous) => conceptsConflict(previous, concept, variety))) {
      if (extra > input.count + candidates.length + 5) break;
      continue;
    }
    chosen.push(again);
    accepted.push(concept);
  }
  return chosen.slice(0, input.count);
}
