import type { CreativeControls } from "./creative";

const PORTRAIT_FRAMES = [
  "close-up portrait", "head-and-shoulders portrait", "waist-up portrait",
  "three-quarter portrait", "full-length portrait", "environmental portrait",
] as const;

const ACTION_FRAMES = [
  "medium shot of the activity", "three-quarter view of the activity",
  "environmental portrait", "side view of the activity", "over-the-shoulder view",
] as const;

const POSE_FRAMES = ["waist-up portrait", "three-quarter portrait", "full-length portrait", "environmental portrait"] as const;

const PEOPLE = /\b(people|person|man|woman|men|women|adult|child|children|kid|boy|girl|baby|newborn|toddler|teenager|senior|family|couple|friend|mother|father|parent|grandmother|grandfather|santa|caroler|employee|colleague|coworker|professional|entrepreneur|businessman|businesswoman|doctor|nurse|patient|teacher|student|scientist|engineer|worker|chef|baker|farmer|athlete|runner|cyclist|musician|singer|artist|bride|groom|customer|shopper|waiter|waitress|florist|concierge)s?\b/i;
const ACTION = /\b(cook(?:s|ed|ing)?|bak(?:e|es|ed|ing)|chop(?:s|ped|ping)?|cut(?:s|ting)?|stir(?:s|red|ring)?|pour(?:s|ed|ing)?|carry|carries|carried|carrying|load(?:s|ed|ing)?|wrap(?:s|ped|ping)?|decorat(?:e|es|ed|ing)|repair(?:s|ed|ing)?|operat(?:e|es|ed|ing)|typ(?:e|es|ed|ing)|examin(?:e|es|ed|ing)|treat(?:s|ed|ing)?|serv(?:e|es|ed|ing)|plant(?:s|ed|ing)?|harvest(?:s|ed|ing)?|paint(?:s|ed|ing)?|play(?:s|ed|ing)?|run|runs|running|cycl(?:e|es|ed|ing)|swim|swims|swimming|lifting|working|singing|dancing|toasting|walking|explaining|teaching|presenting|interacting)\b/i;

function shuffled<T>(items: readonly T[], random: () => number): T[] {
  const deck = [...items];
  for (let index = deck.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [deck[index], deck[other]] = [deck[other], deck[index]];
  }
  return deck;
}

/** Separate shuffled decks avoid adding extra model calls or changing stored prompts. */
export function peopleFramingDecks(random: () => number = Math.random) {
  return { portraits: shuffled(PORTRAIT_FRAMES, random), actions: shuffled(ACTION_FRAMES, random), poses: shuffled(POSE_FRAMES, random) };
}

/** Detect actual human subjects, not the theme label or a "With People" checkbox. */
export function depictsPeople(scene: string): boolean {
  const visible = (scene.split(/\b(?:for|about)\b/i)[0] ?? scene)
    .replace(/\b(?:santa(?: claus)?|human|person|man|woman)\s+(?:figurine|ornament|statue|sculpture|doll)s?\b/gi, "decoration")
    .replace(/\b(?:cat|dog|kitten|puppy|penguin|rabbit|bear|animal)\s*[—–-]\s*(?:chef|doctor|worker|teacher|artist|musician)\b/gi, "animal")
    .replace(/\b(?:cat|dog|kitten|puppy|penguin|rabbit|bear|animal)\s+(?:chef|doctor|worker|teacher|artist|musician)\b/gi, "animal")
    .replace(/\b(?:chef|doctor|worker|teacher|artist|musician)\s+(?:cat|dog|kitten|puppy|penguin|rabbit|bear)\b/gi, "animal");
  return PEOPLE.test(visible);
}

/** A framing already described by the scene takes precedence over random Auto. */
export function scenePeopleFraming(scene: string): string | null {
  if (/\bside[- ]profile\b/i.test(scene)) return "profile portrait";
  if (/\b(close[- ]up|headshot|head[- ]and[- ]shoulders)\b/i.test(scene)) return "close-up portrait";
  if (/\b(waist[- ]up|half[- ]length)\b/i.test(scene)) return "waist-up portrait";
  if (/\b(full[- ]body|full[- ]length)\b/i.test(scene)) return "full-length portrait";
  if (/\bmedium (shot|framing)\b/i.test(scene)) return "medium shot";
  if (/\bwide (shot|framing)|environmental portrait\b/i.test(scene)) return "environmental portrait";
  if (/\bover[- ]the[- ]shoulder\b/i.test(scene)) return "over-the-shoulder view";
  if (/\bthree[- ]quarter (portrait|view)\b/i.test(scene)) return "three-quarter portrait";
  if (/\bportrait\b/i.test(scene)) return "portrait";
  return null;
}

export function peopleAutoFraming(
  scene: string,
  controls: CreativeControls,
  index: number,
  decks: ReturnType<typeof peopleFramingDecks>,
): { framing: string; alreadyInScene: boolean } | null {
  if (controls.visualStyle !== "photo" || controls.people === "none" || controls.framing !== "auto" || !depictsPeople(scene)) return null;
  const described = scenePeopleFraming(scene);
  if (described) return { framing: described, alreadyInScene: true };
  // Do not turn an action, group, or newborn scene into an adult headshot.
  const contextual = ACTION.test(scene) || /\b(people|family|couple|friends|group|team|children|baby|newborn|toddler|men|women|colleagues|coworkers|employees|doctors|nurses|students|workers)\b/i.test(scene);
  const bodyPose = /\b(arms (?:folded|crossed)|folded arms|crossed arms|hands? (?:on (?:her |his |their )?hips|in (?:a |her |his |their )?pockets?|resting on)|leaning|seated|sitting)\b/i.test(scene);
  const deck = contextual ? decks.actions : bodyPose ? decks.poses : decks.portraits;
  return { framing: deck[index % deck.length], alreadyInScene: false };
}

/** A changed visible pose is useful stock variety; lighting alone still is not. */
export function stockPeoplePoseKey(scene: string): string | undefined {
  if (!depictsPeople(scene) || ACTION.test(scene)) return undefined;
  if (/\b(?:arms (?:folded|crossed)|(?:folded|crossed) arms)\b/i.test(scene)) return "folded-arms";
  if (/\bhands? (?:in|inside) (?:a |her |his |their )?pockets?\b/i.test(scene)) return "hand-in-pocket";
  if (/\bhands? on (?:her |his |their )?hips\b/i.test(scene)) return "hands-on-hips";
  if (/\bleaning\b/i.test(scene)) return "leaning";
  if (/\b(?:seated|sitting)\b/i.test(scene)) return "seated";
  if (/\barms (?:resting )?(?:at|by) (?:her |his |their )?sides\b/i.test(scene)) return "arms-at-sides";
  return undefined;
}

const POSE_FAMILIES = [
  "relaxed standing portraits, folded arms or one hand in a pocket when the hands are free",
  "seated portraits and a relaxed supported lean when the setting allows it",
  "natural smiles, thoughtful or confident expressions and varied gaze direction",
  "candid interaction, explaining gestures and hands naturally occupied by the actual task",
] as const;

/** Guidance for the scene writer; pose/action are composed together, never bolted on. */
export function peopleVariationGuidance(
  controls: CreativeControls | undefined,
  random: () => number = Math.random,
): string {
  if (controls?.people === "none" || (controls && controls.visualStyle !== "photo")) return "";
  if (controls?.framing === "flatlay") return "For human scenes preserve the requested top-down view and the task's natural gesture; do not turn it into a posed portrait.";
  const poses = shuffled(POSE_FAMILIES, random);
  const framing = !controls || controls.framing === "auto"
    ? "Mix close-up portraits, head-and-shoulders, waist-up, three-quarter, full-length and environmental portraits; include side and over-the-shoulder views for activities."
    : `Keep the selected ${controls.framing} framing in every scene; vary only compatible pose, expression and gaze.`;
  return `Stock people variety: apply only when humans actually belong in the scene. ${framing}
Explore ${poses.join("; ")}.
Integrate at most one short pose or expression detail into each scene's 28-word sentence. Use different choices across the batch, appropriate to age, role, number of people and category. Folded arms, hands on hips and hands in pockets belong only to compatible posed adults with free hands, not babies, animals or people cooking, carrying objects, treating patients or otherwise using their hands. Preserve the action, explicit user pose and gaze, and any selected framing. Never replace the category's activity just to fit a pose, and never add humans to an object-only scene in Auto. Keep all output descriptive, without anatomical instructions.`;
}
