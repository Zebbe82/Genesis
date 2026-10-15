import sharp from "sharp";
import type { Brief } from "./types";
import { chatText, extractJson } from "./openrouter";

const SYSTEM = `You are a strict microstock image reviewer.
Return JSON only, no markdown:
{"verdict":"keep" or "reject","reason":"one short sentence in Italian"}
Reject when you can see any of these:
- extra or missing fingers
- extra or missing limbs
- broken, melted, or asymmetrical faces
- nonsense, garbled, or unintended text
- incoherent, melted, or impossible objects
The user message states whether a full border and an empty center are required.
If a border is required, reject unless a border is visible on all four sides.
If an empty center is required, reject unless the middle of the image is free of subjects and busy detail.
One clear problem is enough to reject. If the image passes, verdict is keep.`;

export async function reviewImage(
  jpeg: Buffer,
  brief: Brief,
): Promise<{ verdict: "keep" | "reject"; reason: string }> {
  const preview = await sharp(jpeg, { failOn: "none" })
    .resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 80 })
    .toBuffer();

  const user = [
    `Border required on all sides: ${brief.frames ? "yes" : "no"}.`,
    `Empty central copyspace required: ${brief.centralCopyspace ? "yes" : "no"}.`,
    `Text allowed: ${brief.noText ? "no" : "yes"}.`,
    "Review the attached cropped image.",
  ].join(" ");

  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const text = await chatText({
        system: SYSTEM,
        temperature: 0,
        user: [
          { type: "text", text: user },
          {
            type: "image_url",
            image_url: { url: `data:image/jpeg;base64,${preview.toString("base64")}` },
          },
        ],
      });
      const parsed = extractJson(text) as { verdict?: string; reason?: string };
      const verdict = parsed.verdict === "keep" ? "keep" : parsed.verdict === "reject" ? "reject" : null;
      const reason = parsed.reason?.trim();
      if (!verdict || !reason) throw new Error("Verdetto incompleto");
      return { verdict, reason };
    } catch (error) {
      lastError = error;
    }
  }

  const message = lastError instanceof Error ? lastError.message : "cernita non disponibile";
  return {
    verdict: "reject",
    reason: `Cernita non riuscita: ${message}`.slice(0, 280),
  };
}
