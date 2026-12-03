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
  "A Christmas dinner toast around a candlelit table, every place setting fully in frame",
  "A florist tying pine and red berries into Christmas bouquets at a market stall",
  "Santa Claus placing wrapped Christmas gifts beneath a decorated fir tree",
  "A choir rehearsing Christmas carols under warm stage lights",
  "A Christmas market stall with handmade decorations and warm bulbs",
  "Hot cocoa and marshmallows beside a Christmas fireplace",
  "A festive Christmas table centerpiece with candles and pine",
  "Christmas stockings hanging on a mantel",
  "Christmas presents being opened on the floor, ribbons and boxes fully visible",
  "A Christmas wreath of frosted pine and red berries on a wooden door",
  "Red Christmas baubles packed in a wooden box with pine sprigs",
  "Gingerbread Christmas trees with white icing and candy cane decorations",
  "Santa Claus loading Christmas presents onto a red sleigh beside reindeer",
  "A living room where a Christmas tree is being decorated",
  "Carolers in Santa hats singing beside an illuminated Christmas tree",
  "A red sled carrying wrapped Christmas gifts beneath an illuminated fir tree",
  "Christmas parcels wrapped in star-patterned paper with red ribbon and gold bells",
  "A small nativity figurine set on a sideboard at Christmas",
  "Christmas garland with red bows laid along a staircase",
  "A Christmas star topper resting on a ladder step",
  "Candy canes standing in a ceramic jar for Christmas",
  "A snowman wearing a Santa hat beside an outdoor Christmas tree",
  "A reindeer figure in a shop window beside a Christmas sleigh and wrapped gifts",
  "A Christmas card and envelope lying on linen",
  "Christmas decorations and fairy lights covering a snowy house facade",
  "Santa Claus peeking around a chimney with a sack of Christmas presents",
  "An advent calendar hanging on a kitchen door at Christmas",
  "A Christmas tree tied to a car roof with red ribbon and a gold star",
  "A ceramic Santa figurine beside Christmas stockings and pine garland",
];

const CHRISTMAS_CREATIVE = [
  "Santa Claus squeezing an overflowing sack of Christmas gifts into a tiny elevator",
  "A cat asleep inside a Christmas wreath while baubles hang from its whiskers",
  "Santa Claus untangling Christmas fairy lights wrapped around his boots",
  "Reindeer inspecting a map beside a Christmas sleigh piled with presents",
  "A dog guarding Christmas presents while wearing oversized reindeer antlers",
  "Santa Claus balancing a towering stack of Christmas gift boxes on a doorstep",
];

const CHRISTMAS_PARADOX = [
  "Santa Claus waiting at a bus stop with reindeer and a sack of Christmas gifts",
  "A giant Christmas bauble towing a tiny sleigh carrying Santa Claus",
  "Santa Claus sunbathing on a tropical beach beside a Christmas tree made of seashells",
  "Reindeer seated at a Christmas dinner table while Santa Claus serves carrots",
  "A Christmas tree decorating a tiny seated Santa Claus with fairy lights",
  "A penguin delivering Christmas gifts from a sleigh pulled by toy reindeer",
  "Santa Claus doing laundry as Christmas stockings overflow from every machine",
  "A snowman selling miniature Christmas trees from an ice cream cart",
  "Christmas gingerbread people building a life-sized house from wrapped presents",
  "Santa Claus riding a toy train through towering Christmas gift boxes",
  "A reindeer using a treadmill to pull a stationary Christmas sleigh",
  "A Christmas wreath serving as a tiny Ferris wheel for ceramic Santa figurines",
];

// Concrete alternatives to broad menu labels; a scene can show health or business
// without literally putting the words "health" or "business" in the picture.
const CATEGORY_CUES: Record<string, string> = {
  food: "food|meal|dish|fruit|vegetable|bread|pasta|salad|pizza|sushi|dessert|pastry|cake|soup|cheese|burger|sandwich|noodle|ramen|taco|curry|steak|seafood|fish|shrimp|rice|risotto|pancake|waffle|croissant|cookie|chocolate|ice cream|berry|berries|apple|orange|lemon|tomato|avocado|herb|spice|olive oil|coffee|espresso|tea|juice|smoothie|cocktail|wine|beer|lemonade|picnic|brunch|breakfast|lunch|dinner|snack|ingredient|recipe|baking|bakery|grill|barbecue",
  health: "doctor|nurse|patient|stethoscope|thermometer|blood pressure|medical|hospital|clinic|examination|vaccine|physician|surgeon|dentist|pharmacist|pharmacy|medicine|medication|pill|prescription|syringe|x-ray|mri|scan|bandage|first aid|wheelchair|physiotherapist|physiotherapy|therapist|ambulance|paramedic|laboratory|lab coat|microscope|heart rate|blood test|checkup|check-up|caregiver|wellness|meditation|yoga",
  technology: "computer|laptop|smartphone|robot|circuit|microchip|server|tablet|keyboard|processor|drone|headset|virtual reality|vr|augmented reality|3d printer|smartwatch|wearable|monitor|data center|fiber optic|motherboard|semiconductor|sensor|code|coding|programmer|developer|software|artificial intelligence|ai|hologram|satellite|antenna|router|electric car|charging station|gadget",
  "the office": "office|desk|colleague|coworker|workstation|boardroom|business|meeting",
  "remote work": "remote work|working from home|home office|video call|telework|freelancer",
  "a business meeting": "business meeting|boardroom|colleagues|coworkers|conference table|business presentation",
  fitness: "fitness|exercise|workout|gym|dumbbell|athlete|stretching|treadmill|training|kettlebell|barbell|push-up|pull-up|squat|plank|yoga|pilates|jogging|jogger|running|runner|spin class|rowing machine|resistance band|jump rope|boxing|personal trainer|weightlifting|crossfit|yoga mat|sweat",
  ecology: "ecology|recycling|reusable|solar panel|wind turbine|compost|renewable|waste sorting|seedling|recycle bin|recycled|plastic-free|zero waste|tree planting|planting|reforestation|electric car|bicycle commute|beach cleanup|litter|refill|beeswax wrap|cloth bag|tote bag|rain barrel|green roof|vertical garden|beehive|pollinator|sustainable|eco-friendly",
  travel: "travel|traveler|traveller|tourist|suitcase|backpack|backpacker|landmark|luggage|passport|map|airport|airplane|plane|boarding pass|train station|road trip|camper van|campervan|hotel|hostel|cruise|ferry|guidebook|sightseeing|postcard|souvenir|compass|hiker|trail|vacation|holiday|journey|departure board",
  sport: "sport|athlete|football|soccer|basketball|tennis|swimming|swimmer|volleyball|gymnast|cyclist|runner|racket|golf|golfer|baseball|rugby|hockey|skier|skiing|snowboard|surfer|surfing|climber|climbing|boxer|boxing|fencing|rowing|marathon|stadium|referee|goalkeeper|trophy|medal|skateboard|skateboarder|kayak|sprinter|hurdle|ball",
  animals: "animal|dog|puppy|cat|kitten|horse|pony|elephant|bird|fox|rabbit|lion|tiger|penguin|deer|bear|owl|parrot|eagle|duck|goose|cow|calf|sheep|lamb|goat|pig|piglet|chicken|hen|squirrel|hedgehog|hamster|turtle|tortoise|frog|giraffe|zebra|monkey|gorilla|koala|panda|kangaroo|wolf|otter|seal|whale|dolphin|fish|butterfly|bee|ladybug|camel|donkey|llama|alpaca",
  "a dog": "dog|puppy|puppies|retriever|labrador|terrier|poodle|beagle|bulldog|husky|dachshund",
  "a cat": "cat|kitten|kittens|tabby|siamese|feline",
  family: "family|families|parent|mother|father|mom|dad|grandparent|grandmother|grandfather|grandma|grandpa|siblings|brother|sister|daughter|son|toddler|baby|newborn",
  children: "child|children|kid|kids|boy|girl|schoolchild|schoolchildren|toddler|preschooler|pupil|baby|teenager",
  "older adults": "older adult|elderly|senior|grandmother|grandfather|retiree",
  "a home interior": "interior|living room|bedroom|kitchen|bathroom|hallway|staircase|dining room|reading room",
  nature: "nature|forest|woods|tree|trees|mountain|river|lake|waterfall|wildflower|meadow|wildlife|landscape|valley|canyon|cliff|coast|shoreline|ocean|sea|beach|dune|desert|glacier|volcano|moss|fern|mushroom|leaf|leaves|sunrise|sunset|rainbow|stream|creek|island|hill|field|prairie|jungle|rainforest|cave",
  spring: "spring|blossom|blossoms|tulip|daffodil|budding|cherry bloom|cherry blossom|magnolia|crocus|hyacinth|lilac|bluebell|nest|ducklings|lambs|seedling|primrose",
  summer: "summer|sunbathing|sunflower|beach|swimming pool|deckchair|popsicle|ice cream|watermelon|sunscreen|sun hat|sunglasses|flip-flops|sandcastle|surfboard|lemonade|picnic|hammock|beach umbrella|parasol|inflatable|lavender field",
  autumn: "autumn|fall leaves|fallen leaves|pumpkin|acorn|chestnut|golden foliage|maple leaf|maple leaves|red leaves|orange leaves|harvest|apple picking|hay bale|scarecrow|mushroom|squash|gourd|corn maze|cider|wool scarf|rake|raking",
  winter: "winter|snow|snowy|snowfall|snowflake|ice|icicle|frost|frosty|frozen|snowman|sled|sledding|ski|skiing|skier|ice skating|skates|mittens|knitted scarf|hot chocolate|fireplace|blizzard|igloo",
  halloween: "halloween|jack-o-lantern|witch|ghost|skeleton|haunted|spiderweb|trick-or-treat",
  easter: "easter|painted eggs|decorated eggs|bunny|egg hunt",
  "valentine's day": "valentine|heart-shaped|red roses|romantic gift|love letter",
  "a birthday": "birthday|birthday cake|party hat|candles|balloons",
  "a wedding": "wedding|bride|groom|bridal|marriage|wedding rings",
  music: "music|musician|guitar|guitarist|piano|pianist|violin|violinist|cello|drum|drummer|saxophone|trumpet|flute|ukulele|accordion|harp|orchestra|choir|singer|microphone|headphones|vinyl|record player|turntable|dj|concert|sheet music|metronome|synthesizer",
  art: "art|artist|painting|painter|sculpture|sculptor|pottery|potter|ceramic|clay|canvas|easel|paintbrush|palette|watercolor|sketch|sketchbook|drawing|charcoal|mural|graffiti|gallery|museum|calligraphy|printmaking|mosaic|weaving|embroidery",
};

function hasCue(text: string, cue: string): boolean {
  return new RegExp(`\\b(?:${cue})s?\\b`, "i").test(text);
}

export function isArchitectureSceneTheme(theme: string): boolean {
  return theme.toLowerCase().split(/\s+[—–]\s+/)[0]?.trim() === "a home interior";
}

/** A category label alone is not a visible subject. Reject weak scenes before rendering. */
export function sceneFitsTheme(scene: string, theme: string): boolean {
  // A connection explained only after "for/about" is not a depicted subject.
  const text = scene.trim().split(/\b(?:for|about|in celebration of|in honor of)\b/i)[0]?.trim() ?? "";
  if (!text) return false;
  if (/\bchristmas\b/i.test(theme)) {
    return /\b(santa(?: claus)?|nativity|candy canes?|advent calendar|gingerbread|christmas (?:fir |pine )?(?:trees?|baubles?|ornaments?|wreaths?|stockings?|gifts?|presents?|sleigh|garland|market|decorations?|carols?|cards?|star|parcels?|bouquets?|fireplace|table|dinner)|(?:decorated|illuminated) (?:fir|christmas) tree)\b/i.test(text);
  }
  const category = theme.toLowerCase().split(/\s+[—–]\s+/)[0]?.trim() ?? "";
  const cues = CATEGORY_CUES[category];
  if (cues) return hasCue(text, cues);
  const words = category.match(/[a-z]{3,}/g)?.filter((word) => !["the", "and", "with", "for"].includes(word)) ?? [];
  return words.length === 0 || words.some((word) => new RegExp(`\\b${word.replace(/s$/, "")}s?\\b`, "i").test(text));
}

/** Keep some Santa in a catalog Christmas batch without imposing him on a custom subject. */
export function includeSanta(scenes: string[], theme: string, count: number, avoid: readonly string[] = []): string[] {
  if (!/^christmas$/i.test(theme.trim()) || count < 6 || scenes.some((scene) => /\bsanta\b/i.test(scene))) return scenes;
  const santa = CHRISTMAS_SCENES.find((scene) => /\bsanta\b/i.test(scene) && !avoid.includes(scene));
  if (!santa) return scenes;
  return [santa, ...scenes].slice(0, count);
}

/**
 * Situational, setting, and mood variations. The subject stays itself.
 * Used only when variety is above 0.25. Order changes on every fill.
 */
const SITUATION_PATTERNS = [
  "A quiet sunlit morning centered on {theme}",
  "A rain-streaked window with {theme} still the subject",
  "A blue-hour moment arranged around {theme}",
  "A tidy studio sweep with {theme} as the only subject",
  "A weekend market stall devoted to {theme}",
  "A bright storefront display of {theme}",
  "A misty dawn scene featuring {theme}",
  "A bold composition with {theme} oversized beside its everyday accessories",
  "A warm lamp-lit evening centered on {theme}",
  "A close overhead view of {theme}",
  "A side-angle view of {theme} on a clean surface",
  "Another authentic setting where {theme} is unmistakable",
];

const INTERIOR_SCENES = [
  "A sunlit living room with arched windows, a low sofa and built-in oak shelving",
  "A compact kitchen centered on a terrazzo island and one continuous line of cabinets",
  "A double-height interior with an oak staircase leading to a reading mezzanine",
  "A bedroom with a linen bed and a built-in window seat",
  "A tiled bathroom with a curved partition, a wall light and a freestanding basin",
  "A narrow entrance hallway with a bench below a row of high windows",
  "A dining room with exposed timber beams and a long table beneath a skylight",
  "A living room arranged around a fireplace, with two deep alcoves for books",
];

const INTERIOR_PARADOX = [
  "A compact living room built around an oversized door swinging on visible hinges",
  "A stepped home interior with a staircase-wide armchair on a solid mezzanine landing",
  "A hallway floored like a chessboard, with human-sized chess seats along the walls",
  "A reading room lined with door-sized book spines hinged like ordinary cabinet doors",
  "A dining room with a giant folded-paper ceiling canopy mounted to a visible frame",
];

/** Professions the fallback must never invent when the user named a different role. */
const UNRELATED_JOB = /\b(bikers?|djs?|mechanic|mechanics|rockstars?|rock star|surfers?|bartenders?)\b/i;

let situationNonce = 0;

function variedSituations(theme: string, variety: number): string[] {
  situationNonce += 1;
  const lines = /^christmas$/i.test(theme)
    ? variety >= 0.85 ? CHRISTMAS_PARADOX : CHRISTMAS_CREATIVE
    : isArchitectureSceneTheme(theme) && variety >= 0.85
      ? INTERIOR_PARADOX
      : SITUATION_PATTERNS.map((pattern) => pattern.replaceAll("{theme}", theme));
  const shift = situationNonce % lines.length;
  return [...lines.slice(shift), ...lines.slice(0, shift)];
}

const ACTOR_WORD =
  /\b(cats?|kittens?|dogs?|puppies|people|persons?|men|man|women|woman|children|child|babies|baby|animals?)\b/i;

/** Keeps a named subject and role. A cat chef is never replaced by a plate of food. */
export function enforceSubject(scene: string, lock: string): string {
  const subject = lock.trim();
  let text = scene.trim();
  if (!subject) return text;
  if (UNRELATED_JOB.test(text) && !UNRELATED_JOB.test(subject)) {
    text = `${subject} in a different setting, mood, and action, still exactly ${subject}`;
  }
  const actor = subject.match(ACTOR_WORD)?.[0];
  const chef = /\bchef\b/i.test(subject);
  const missingSubject = !text.toLowerCase().includes(subject.toLowerCase());
  const missingActor = Boolean(actor) && !ACTOR_WORD.test(text);
  const missingChef = chef && !/\bchef\b/i.test(text);
  if (missingSubject || missingActor || missingChef) {
    text =
      chef && actor
        ? `${subject}. A ${actor} chef visibly cooking with pans and ingredients. ${text}`
        : `${subject}. ${text}`;
  }
  return text.replace(/\s+/g, " ").trim();
}

/** Share of quirky scenes. Zero at or below 0.25, about 0.55 at variety 1. */
/** Quirky share. Zero through Varied (below 0.5), partial at Creative, 0.55 at Weird. */
export function twistShare(variety: number): number {
  if (!(variety >= 0.5)) return 0;
  if (variety < 0.85) return 0.35;
  return 0.55;
}

/** Coherent scenes for any other theme. The theme is the subject, not a second random object. */
const GENERIC_PATTERNS = [
  "A clear commercial view centered on {theme}",
  "A styled tabletop whose only subject is {theme}",
  "A shop window display devoted to {theme}",
  "Morning light on a clean surface arranged as {theme}",
  "An overhead view of {theme} with only props that belong to it",
  "A close detail of {theme}",
  "A wide view of a place that is unmistakably about {theme}",
  "A cultural variation of {theme} using only objects that belong to it",
  "A festive arrangement that a viewer would name as {theme}",
  "A clear presentation of the characteristic details of {theme}",
  "A tidy interior where {theme} is the obvious subject",
  "A market display selling {theme}",
  "A still life of {theme} on linen",
  "A characteristic action directly involving {theme}",
  "An everyday interaction whose main subject is {theme}",
  "A shelf arranged only around {theme}",
  "A living-room corner devoted to {theme}",
  "Recognizable materials and tools specific to {theme}",
  "A sunlit studio sweep whose only subject is {theme}",
  "A side-angle commercial frame of {theme}",
  "A blue-hour commercial frame of {theme}",
  "A lamp-lit commercial frame of {theme}",
  "A second table styling of {theme}",
  "A third angle of {theme} in a clean setting",
  "A typical stage in the process directly associated with {theme}",
  "A completed result directly associated with {theme}",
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
  const generic = GENERIC_PATTERNS.map((pattern) => pattern.replaceAll("{theme}", theme));
  return scenesFrom(isArchitectureSceneTheme(theme) ? [...INTERIOR_SCENES, ...generic] : generic);
}

function shuffleLines(lines: readonly string[]): string[] {
  const copy = [...lines];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    const current = copy[index];
    copy[index] = copy[swap] ?? current;
    copy[swap] = current;
  }
  return copy;
}

function withTheme(scene: string, themeEn: string): string {
  const trimmed = scene.trim();
  return sceneFitsTheme(trimmed, themeEn) ? trimmed : "";
}

/** Drafts first, then classic scenes. Situational fills are shuffled and only cover gaps. */
export function assembleThemeScenes(input: {
  themeEn: string;
  drafts: readonly string[];
  count: number;
  variety: number;
  avoid?: readonly string[];
  /** When set, every scene keeps this subject and role. */
  subjectLock?: string;
}): string[] {
  const lock = input.subjectLock?.trim() ?? "";
  const theme = lock || input.themeEn.trim() || "the subject";
  const variety = Number.isFinite(input.variety) ? Math.min(1, Math.max(0, input.variety)) : 1;
  const blocked = new Set((input.avoid ?? []).map((scene) => scene.trim().toLowerCase()).filter(Boolean));
  const local = shuffleLines(
    scenesForTheme(theme)
      .map((item) => item.scene)
      .filter((scene) => !blocked.has(scene.trim().toLowerCase())),
  );
  const width = variety <= 0 ? local.length : Math.max(1, Math.round(1 + (local.length - 1) * variety));
  const classic = local.slice(0, width);
  const twists = twistShare(variety) > 0 ? variedSituations(theme, variety) : [];
  const mixed: string[] = input.drafts.map((scene) => withTheme(scene, theme)).filter(Boolean);
  let classicIndex = 0;
  let twistIndex = 0;
  while (mixed.length < Math.max(input.count, classic.length + twists.length) && (classicIndex < classic.length || twistIndex < twists.length)) {
    const wantTwist =
      twists.length > 0 &&
      twistIndex < Math.round((classicIndex + twistIndex + 1) * twistShare(variety));
    if ((wantTwist || classicIndex >= classic.length) && twistIndex < twists.length) {
      mixed.push(withTheme(twists[twistIndex] ?? "", theme));
      twistIndex += 1;
      continue;
    }
    if (classicIndex < classic.length) {
      mixed.push(classic[classicIndex] ?? "");
      classicIndex += 1;
      continue;
    }
    break;
  }
  const chosen: string[] = [];
  const accepted: Concept[] = (input.avoid ?? []).map((scene) => conceptOf(scene, [theme]));
  for (const candidate of mixed) {
    if (chosen.length >= input.count) break;
    if (!candidate) continue;
    const concept = conceptOf(candidate, [theme]);
    if (accepted.some((previous) => conceptsConflict(previous, concept, variety))) continue;
    chosen.push(lock ? enforceSubject(candidate, lock) : candidate);
    accepted.push(concept);
  }
  return includeSanta(chosen.slice(0, input.count), theme, input.count, input.avoid);
}
