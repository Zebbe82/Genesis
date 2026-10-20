/** Concept identity for one lot. Angle, light, and rewording do not make a new concept. */

export type Concept = {
  gestures: string[];
  objects: string[];
  tokens: string[];
};

const GESTURES: { id: string; words: string[] }[] = [
  {
    id: "pour",
    words: [
      "pour",
      "poured",
      "pouring",
      "pours",
      "cascade",
      "cascading",
      "cascades",
      "stream",
      "streaming",
      "streams",
      "splash",
      "splashing",
      "splashes",
      "drizzle",
      "drizzling",
      "drizzles",
      "flow",
      "flowing",
      "flows",
    ],
  },
  { id: "stir", words: ["stir", "stirred", "stirring", "stirs"] },
  { id: "drink", words: ["drink", "drinking", "drinks", "drank", "sip", "sipped", "sipping", "sips"] },
  {
    id: "cut",
    words: [
      "cut",
      "cutting",
      "cuts",
      "slice",
      "slicing",
      "sliced",
      "slices",
      "chop",
      "chopping",
      "chopped",
      "chops",
      "score",
      "scoring",
      "scored",
      "scores",
    ],
  },
  {
    id: "hold",
    words: ["hold", "holding", "holds", "held", "carry", "carrying", "carried", "carries"],
  },
  { id: "walk", words: ["walk", "walking", "walked", "walks"] },
  { id: "sit", words: ["sit", "sitting", "sits", "sat"] },
];

const OBJECTS: { id: string; words: string[] }[] = [
  {
    id: "cup",
    words: ["cup", "cups", "mug", "mugs", "glass", "glasses", "tumbler", "demitasse", "teacup", "saucer"],
  },
  {
    id: "coffee",
    words: [
      "coffee",
      "espresso",
      "latte",
      "cappuccino",
      "americano",
      "macchiato",
      "mocha",
      "brew",
    ],
  },
  {
    id: "milk",
    words: ["milk", "cream", "creamer", "foam", "froth", "frothed", "steamed"],
  },
  { id: "bread", words: ["bread", "loaf", "loaves", "baguette"] },
  { id: "bicycle", words: ["bicycle", "bicycles", "bike", "bikes"] },
];

const STOP = new Set([
  "a",
  "an",
  "the",
  "of",
  "into",
  "in",
  "on",
  "onto",
  "with",
  "and",
  "or",
  "from",
  "to",
  "for",
  "about",
  "that",
  "this",
  "these",
  "those",
  "another",
  "other",
  "same",
  "its",
  "their",
  "them",
  "than",
  "then",
  "just",
  "very",
  "more",
  "most",
  "some",
  "any",
  "each",
  "every",
  "both",
  "not",
  "no",
  "nor",
  "but",
  "so",
  "if",
  "as",
  "be",
  "is",
  "are",
  "was",
  "were",
  "been",
  "being",
  "have",
  "has",
  "had",
  "do",
  "does",
  "did",
  "will",
  "would",
  "can",
  "could",
  "should",
  "may",
  "might",
  "must",
  "also",
  "still",
  "already",
  "while",
  "during",
  "after",
  "before",
  "between",
  "among",
  "within",
  "without",
  "across",
  "along",
  "beside",
  "near",
  "inside",
  "outside",
  "upon",
  "via",
  "per",
  "plus",
  "using",
  "use",
  "used",
  "made",
  "make",
  "like",
  "such",
  "well",
  "only",
  "even",
  "much",
  "many",
  "few",
  "several",
  "own",
  "different",
  "various",
  "single",
  "whole",
  "part",
  "parts",
  "one",
  "two",
  "three",
  "over",
  "under",
  "through",
  "by",
  "at",
  "up",
  "down",
  "out",
  "off",
  "again",
  "further",
  "once",
  "here",
  "there",
  "when",
  "where",
  "why",
  "how",
  "all",
  "each",
  "which",
  "who",
  "whom",
  "what",
  "into",
  "photorealistic",
  "stock",
  "photograph",
  "illustration",
  "framing",
  "light",
  "accent",
  "color",
  "note",
  "include",
  "adult",
  "people",
  "frame",
  "original",
  "microstock",
  "set",
  "distinct",
  "slot",
  "camera",
  "distance",
  "time",
  "day",
  "documentary",
  "lifestyle",
  "still",
  "life",
  "environmental",
  "natural",
  "product",
  "gouache",
  "flat",
  "graphic",
  "colored",
  "pencil",
  "watercolor",
  "editorial",
  "ink",
  "wash",
  "paper",
  "linocut",
  "inspired",
  "soft",
  "painted",
  "side",
  "left",
  "right",
  "above",
  "overhead",
  "close",
  "wide",
  "low",
  "high",
  "angle",
  "view",
  "shot",
  "behind",
  "front",
  "profile",
  "center",
  "medium",
  "morning",
  "afternoon",
  "evening",
  "dusk",
  "dawn",
  "overcast",
  "window",
  "warm",
  "cool",
  "golden",
  "blue",
  "hour",
  "studio",
  "diffused",
  "shadow",
  "sun",
  "night",
  "clear",
  "clean",
  "quiet",
  "small",
  "large",
  "big",
  "little",
  "simple",
  "fresh",
  "new",
  "old",
  "young",
  "empty",
  "full",
  "open",
  "closed",
  "long",
  "short",
  "tall",
  "tiny",
  "huge",
  "hero",
  "correct",
  "anatomy",
  "faces",
  "number",
  "limbs",
  "five",
  "fingers",
  "visible",
  "hand",
  "hands",
  "extra",
  "missing",
  "fused",
  "body",
  "incoherent",
  "melted",
  "objects",
  "letters",
  "numbers",
  "logos",
  "watermarks",
  "signage",
  "garbled",
  "writing",
  "anywhere",
  "image",
  "render",
  "text",
  "order",
  "asked",
  "spelled",
  "correctly",
  "decorative",
  "border",
  "four",
  "sides",
  "outer",
  "margin",
  "crop",
  "cannot",
  "bleed",
  "composition",
  "letterboxing",
  "file",
  "cropped",
  "keep",
  "every",
  "important",
  "edge",
  "subject",
  "inset",
  "generous",
  "eat",
  "featured",
  "seen",
  "turned",
  "away",
  "partly",
  "around",
  "built",
  "featuring",
  "connected",
  "suggest",
  "stands",
  "stand",
]);

function roots(word: string): string[] {
  const forms = new Set<string>([word]);
  if (word.length > 5 && word.endsWith("ing")) forms.add(word.slice(0, -3));
  if (word.length > 4 && word.endsWith("ed")) forms.add(word.slice(0, -2));
  if (word.length > 4 && word.endsWith("es")) forms.add(word.slice(0, -2));
  if (word.length > 4 && word.endsWith("s") && !word.endsWith("ss")) forms.add(word.slice(0, -1));
  for (const form of [...forms]) {
    if (form.length > 4 && form.endsWith("e")) forms.add(form.slice(0, -1));
    if (/[bcdfghjklmnpqrstvwxz]$/.test(form)) forms.add(form + form.slice(-1));
  }
  return [...forms];
}

function familyIndex(groups: { id: string; words: string[] }[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const group of groups) {
    for (const word of group.words) {
      for (const form of roots(word)) map.set(form, group.id);
    }
  }
  return map;
}

const GESTURE_INDEX = familyIndex(GESTURES);
const OBJECT_INDEX = familyIndex(OBJECTS);

export function tokenize(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 0);
}

function lookup(index: Map<string, string>, token: string): string | undefined {
  return index.get(token) ?? index.get(roots(token)[0] ?? token);
}

export function conceptOf(text: string, ignore: readonly string[] = []): Concept {
  const ignored = new Set(ignore.flatMap((item) => tokenize(item)));
  const gestures = new Set<string>();
  const objects = new Set<string>();
  const tokens: string[] = [];
  let lastContent = "";

  for (const token of tokenize(text)) {
    const gesture = lookup(GESTURE_INDEX, token);
    const object = lookup(OBJECT_INDEX, token);
    if (gesture) gestures.add(gesture);
    if (object) objects.add(object);
    if (gesture || object || ignored.has(token) || STOP.has(token)) continue;
    if (token.length <= 3) continue;
    tokens.push(token);
    lastContent = token;
  }

  const uniqueTokens = [...new Set(tokens)].sort();
  if (gestures.size === 0 && objects.size === 0 && lastContent) objects.add(`noun:${lastContent}`);

  return {
    gestures: [...gestures].sort(),
    objects: [...objects].sort(),
    tokens: uniqueTokens,
  };
}

export function conceptKey(concept: Concept): string {
  return `g:${concept.gestures.join(",")}|o:${concept.objects.join(",")}|t:${concept.tokens.join(",")}`;
}

export function conceptFromKey(key: string): Concept {
  const read = (label: string) =>
    key.match(new RegExp(`${label}:([^|]*)`))?.[1]?.split(",").filter(Boolean) ?? [];
  return {
    gestures: read("g"),
    objects: read("o"),
    tokens: read("t"),
  };
}

function overlap(left: string[], right: string[]): number {
  if (left.length === 0 || right.length === 0) return 0;
  const rightSet = new Set(right);
  let shared = 0;
  for (const token of left) {
    if (rightSet.has(token)) shared += 1;
  }
  return shared / (left.length + right.length - shared);
}

function bare(concept: Concept): boolean {
  return concept.gestures.length === 0 && concept.objects.length === 0 && concept.tokens.length === 0;
}

/** Variety 0 never conflicts. At 1, a shared gesture, object, or rewording does. */
export function conceptsConflict(left: Concept, right: Concept, variety: number): boolean {
  if (!(variety > 0)) return false;
  const limit = 2 * (1 - variety);
  let score = 0;
  if (left.gestures.some((gesture) => right.gestures.includes(gesture))) score += 1;
  if (left.objects.some((object) => right.objects.includes(object))) score += 1;
  if (bare(left) && bare(right)) score += 1;
  const shared = overlap(left.tokens, right.tokens);
  if (shared >= 0.5) score += 1;
  else if (shared >= 0.34) score += 0.6;
  if (variety >= 0.75 && left.tokens.some((token) => right.tokens.includes(token))) score += 1;
  return score > limit;
}

/** Concrete nouns that are not a cup, a pour, coffee, or milk. */
const FALLBACK_NOUNS = `
bicycle violin lantern apron satchel ladder kite bell bowl blanket desk chair basket hammer umbrella
telescope suitcase cushion notebook scissors easel drum flute anchor saddle mailbox fence gate tent
canoe shovel rake broom clock mirror compass typewriter fountain wheelbarrow harp loom anvil quill
globe trunk wagon spool thimble helmet scarf glove boot sandal coat jacket sweater vest pillow quilt
rug curtain bookshelf cabinet drawer stool bench crate barrel bucket rope chain nail screw hinge latch
wallet purse backpack briefcase folder stamp envelope postcard guitar trumpet cello banjo accordion
harmonica microphone radio piano kettle skillet spatula whisk tongs peeler grater colander platter
napkin tablecloth candlestick lanterns fern cactus succulent sunflower tulip daisy orchid lavender
rosemary thyme basil ivy moss pinecone acorn wreath bouquet wrench pliers chisel mallet sandpaper
palette canvas yarn needle thread button zipper bead ribbon lighthouse windmill barn cottage cabin
pier bridge tower castle greenhouse sparrow robin heron fox deer rabbit turtle owl swan horse sheep
goat rooster sparrowhawk wheelbarrows accordionist bookshelf ladderback satchels cushions notebooks
anchors saddles mailboxes fountains wheelbarrow harpists looms anvils quills globes trunks wagons
spools thimbles helmets scarves gloves boots sandals coats jackets sweaters vests pillows quilts rugs
curtains bookshelves cabinets drawers stools benches crates barrels buckets ropes chains nails screws
hinges latches wallets purses backpacks briefcases folders stamps envelopes postcards guitars trumpets
cellos banjos accordions harmonicas microphones radios pianos kettles skillets spatulas whisks tongs
peelers graters colanders platters napkins tablecloths candlesticks ferns cacti succulents sunflowers
tulips daisies orchids lavenders rosemaries basils ivies mosses pinecones acorns wreaths bouquets
wrenches pliers chisels mallets palettes canvases yarns needles threads buttons zippers beads ribbons
lighthouses windmills barns cottages cabins piers bridges towers castles greenhouses sparrows robins
herons foxes deer rabbits turtles owls swans horses sheep goats roosters compasses typewriters
fountains flutes drums easels scissors notebooks cushions suitcases telescopes umbrellas hammers
baskets chairs desks blankets bowls bells kites ladders satchels aprons lanterns violins bicycles
sextant barometer hourglass metronome tripod monopod lenshood viewfinder darkcloth bellows shutter
tripods sextants barometers metronomes bellows shutters kevlar kayak paddle lifevest oar rowboat
dinghy skiff schooner mast rigging buoy channelmarker breakwater jetty quay wharf drydock boatyard
sawhorse workbench vise clamp caliper ruler protractor triangle squarelevel plumbob chalkline
toolbox cratewood pegboard hookrail malletset dowel spindle lathe chiselroll oilstone strop rasp
filecard burnisher gouge adze froe drawknife spokeshave inshave scorp travisher
abacus alembic amulet astrolabe awl axle badge bandana binoculars birdbath birdhouse
blotter bobbin bookend boomerang boulder bracelet brick buckle bulldozer bust
candelabra canister carousel cart cashbox cauldron chalkboard clapper clarinet clasp
cleat cloak clogs cobblestone coin collar column comb corbel corkboard cradle crank
crock crowbar dice doorknob doormat dovetail drumstick dustpan earring eggbeater emblem
feather fiddle fig figurehead finial firewood flag footstool fossil gavel gear gimbal
girder gong grapnel gravestone grinder hammock handbell handtruck hanger harness hasp
hatbox hayfork headstone hoe hood hook horseshoe hose hubcap inkwell jackplane jewel
keel keystone kindling knapsack knob lamp lampshade lattice lectern lifebuoy lock log
luggage magnet mannequin mantel marble mask mattock medal megaphone millstone mitten
mosaic nameplate nest nib notepad oarlock obelisk ocarina oilcan organ ornament ottoman
pail paintbrush parasol pedestal pincushion plaque plow pocketwatch podium pouch pulley
pump puzzle railing ratchet reed reel rocker rollingpin rudder sail sampler saw scale
scoop shears shelf shell shield shoe shuttle sickle sieve sled snare spade sphere
spoon staff stair stake staple statue stencil stove strap sundial tambourine tapestry
tassel ticket tile totem towel trestle trophy trowel tub tweezers vane vault watch
weathercock wedge wheel whetstone whistle winch windchime windowbox wire wok yoke
`.trim().split(/\s+/);

const FORBIDDEN_FALLBACK = /pour|cup|latte|coffee|milk|espresso|cascad|glass|mug|cream|foam|froth|loaf|baguette|bike/i;

function roughRoot(word: string): string {
  if (word.length > 4 && word.endsWith("es")) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

function uniqueNouns(words: string[]): string[] {
  const seen = new Set<string>();
  const nouns: string[] = [];
  for (const word of words) {
    const noun = word.toLowerCase();
    const root = roughRoot(noun);
    if (noun.length <= 3 || seen.has(noun) || seen.has(root) || FORBIDDEN_FALLBACK.test(noun)) continue;
    if (STOP.has(noun) || lookup(GESTURE_INDEX, noun) || lookup(OBJECT_INDEX, noun)) continue;
    seen.add(noun);
    seen.add(root);
    nouns.push(noun);
  }
  return nouns;
}

export const FALLBACK_SUBJECTS = uniqueNouns(FALLBACK_NOUNS);

export function fallbackSubject(index: number): string | null {
  const noun = FALLBACK_SUBJECTS[index];
  if (!noun) return null;
  return `a ${noun}`;
}
