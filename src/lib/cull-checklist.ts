export type CullModule = {
  id: string;
  title: string;
  body: string;
};

/** Defect modules. The vision prompt is built from these, one block each. */
export const CULL_MODULES: readonly CullModule[] = [
  {
    id: "anatomia",
    title: "Human anatomy",
    body: "Extra or missing limbs. Fingers in the wrong number, fused, cut short, or attached badly. Distorted palms, doubled or missing thumbs, impossible wrists and joints. Hands fused into objects or clothes. Arms and legs bent impossibly. A neck that is disconnected or duplicated. Incoherent body proportions. Fused bodies. Parts that pass through solids.",
  },
  {
    id: "volti",
    title: "Faces",
    body: "Doubled, missing, or misaligned eyes. Distorted pupils. Ears attached badly. Teeth fused into a block, or sticking through the lips of a visible mouth. Fused facial features. A nose with duplicated nostrils. A beard crossing the lips or the eyes. Faces fused into hair, hats, or nearby people.",
  },
  {
    id: "animali",
    title: "Animals",
    body: "The wrong number of legs, wings, ears, horns, or tails. Fused or badly attached legs. Distorted beaks and muzzles. Tails starting from the wrong place. Animals fused into furniture or other animals. Anatomy that does not match the species, such as a horse with feline legs. Duplicated heads.",
  },
  {
    id: "utensili",
    title: "Tools",
    body: "Forks whose tines do not match the visible design. Knives, scissors, combs, and toothbrushes with fused or disconnected parts. Handles that do not connect to the working end. Two different objects fused into one. A structure that contradicts the function.",
  },
  {
    id: "stoviglie",
    title: "Tableware",
    body: "Plates and bowls with impossible rims. Glasses with doubled stems. Cups with disconnected handles. A liquid level that does not fit the container. Cutlery passing through plates. Bottles with distorted necks. Transparency with contradictory outlines.",
  },
  {
    id: "sospesi",
    title: "Floating and gravity",
    body: "Objects floating without a plausible support or suspension, even just above a table or a floor. A baton that does not rest on the music stand. Shadows that claim contact while the object is detached. Liquids climbing upward. Objects passing through walls or tables. Furniture feet that do not reach the floor. Wires and chains connected to nothing.",
  },
  {
    id: "geometria",
    title: "Geometry",
    body: "Unintended duplicated parts: handles, wheels, knobs. Broken symmetry where the design is symmetric. Gears that cannot work. Holes that end in solid material. Broken or fused outlines. Parts that look connected but do not touch.",
  },
  {
    id: "prospettiva",
    title: "Perspective",
    body: "Contradictory perspective in the same object, not explained by the lens. Stairs and railings with impossible steps. Doors and drawers with incoherent depth. Nearby people and objects at incompatible scales. Feet and wheels that do not sit on the same plane.",
  },
  {
    id: "luce",
    title: "Light, shadows, reflections",
    body: "Shadows pointing the wrong way for the light, with no second source. Shadows with no object, or resting objects with no contact shadow when the light would show one. Mirrors with impossible people or orientations. Glass with incoherent refraction. Reflections that do not belong to the scene.",
  },
  {
    id: "cibo",
    title: "Food",
    body: "Impossible shapes for a recognizable food. Fruit with doubled stems or incoherent sections. Food fused into the plate or the cutlery. Fish with incoherent fins or tails. Liquids at an impossible level. Steam that does not rise from hot food.",
  },
  {
    id: "abiti",
    title: "Clothes and accessories",
    body: "Impossible seams. Buttons, zippers, and buckles that are disconnected. Sleeves fused into the body. Shoes with doubled soles. Jewelry with broken chains. Watches with distorted faces. Hats fused into the head. Floating accessories.",
  },
  {
    id: "architettura",
    title: "Architecture and furniture",
    body: "Distorted doors and windows. Stairs with impossible steps. Railings that end in mid-air. Furniture with extra or disconnected legs. Shelves floating with no support. Tiles and bricks with impossible joints. Roads and bridges that merge without continuing.",
  },
  {
    id: "veicoli",
    title: "Vehicles and machines",
    body: "Wheels in an incoherent number, detached, or floating. Duplicated steering wheels and controls. Bicycles with an impossible frame. Keyboards with fused keys. Cables that end in nothing or pass through the housing. Malformed dials and gauges.",
  },
  {
    id: "testi",
    title: "Text and symbols",
    body: "Fused, duplicated, or unreadable letters in writing that should be readable. Words with incoherent sequences. Logos with broken geometry. Labels fused into fingers or the package. Do not reject small text that is intentionally unreadable in the distance.",
  },
  {
    id: "artefatti",
    title: "Generation artifacts",
    body: "Unintended duplicates. People, animals, and surfaces fused together. Objects melting for no reason. Edges that disappear. Texture that jumps from one material to another, such as wood continuing onto skin. Geometric fragments. Ghost copies. Small background objects that are clearly distorted, not merely soft because of distance.",
  },
  {
    id: "tema",
    title: "Theme",
    body: "The image does not depict the requested theme and has no visible link to it. A generic subject, the wrong season, or a scene that could be anything is a reject.",
  },
  {
    id: "coerenza",
    title: "Scene coherence",
    body: "Absurd or out-of-place objects for commercial stock. A beach umbrella planted on an indoor dining table. A telescope on a kitchen counter for no reason. An object that does not belong to the place or the action. That is not artistic license: reject it.",
  },
  {
    id: "inquadratura",
    title: "Framing",
    body: "In a wide or medium shot, a person's head or face is awkwardly cut by the top or side edge. Do not reject a deliberate close-up of hands working on an object, or a person turned away whose whole head is still visible.",
  },
];

export function cullModuleById(id: string): CullModule | undefined {
  return CULL_MODULES.find((module) => module.id === id);
}

/** System prompt: every defect module in full, plus the keep/reject rule. */
export function cullChecklistPrompt(): string {
  const modules = CULL_MODULES.map(
    (module, index) => `${index + 1}. ${module.title}\nid: ${module.id}\n${module.body}`,
  ).join("\n\n");
  const ids = CULL_MODULES.map((module) => module.id).join(", ");

  return `HAND & FINGER ANATOMY INSPECTION
If any visible hand or person has deformed hands, fused or melted fingers, the wrong finger count (fewer than 5 or more than 5 visible fingers when the full hand is shown), impossible wrist or joint angles, or a mangled grip on an object, the verdict MUST be "reject".

You are a strict microstock image reviewer.
Return JSON only. No markdown. No extra keys.
{"verdict":"keep" or "reject","reason":"one short English sentence","defects":[{"id":"one of: ${ids}","reason":"one short English sentence"}]}
The verdict may also be tieni, scarta, sì, or no. There is no third outcome.
A defect counts only when it is visible. Do not invent errors on parts that are covered or too small to judge in this preview.
This is commercial microstock. Reject a scene that is off the requested theme. Reject absurd or out-of-place objects, including a beach umbrella on an indoor dining table or a telescope on a kitchen counter. Do not excuse that as surrealism or stylization.
Reject a head or face awkwardly sliced by the top or side border in a full or medium shot. A deliberate close-up of hands working on an object is allowed. Natural asymmetry, occlusion, and legitimate blur are allowed.
A pleasing composition does not excuse a clear structural defect.
Count parts when the number is conventional and visible: fingers, tines, wheels, handles, eyes. Check that each piece is attached to the right piece. Check contact points: feet, furniture legs, cutlery, hands.
Do not infer a defect on a hidden part. If this preview is not sharp enough to be sure, do not declare the defect: verdict is keep.
Several small but obvious defects are enough to reject. Clear light does not save a structural error.
Reject only for a defect you can see. If you are not sure, verdict is keep, defects is [], and reason is "No problem found."
The reason is one short English sentence a customer can read. No field names.
Example, a conductor's baton in front of a music stand that does not touch it: {"verdict":"reject","reason":"The baton is floating and does not rest on the music stand.","defects":[{"id":"sospesi","reason":"The baton is floating and does not rest on the music stand."}]}

${modules}`;
}
