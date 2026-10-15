import sharp from "sharp";
import { pixelSize } from "./ratios";
import type { Brief, PlannedPrompt } from "./types";

function palette(index: number): { paper: string; ink: string; accent: string } {
  const sets = [
    { paper: "#e7e1d8", ink: "#2c2824", accent: "#8c4a32" },
    { paper: "#dfe7e3", ink: "#1e2c28", accent: "#2f5d50" },
    { paper: "#e4e2ee", ink: "#242838", accent: "#3e4c6a" },
    { paper: "#f3e6d4", ink: "#3a2a22", accent: "#c46b3a" },
    { paper: "#efe4e6", ink: "#2e2226", accent: "#8d4458" },
  ];
  return sets[index % sets.length]!;
}

export async function simulateImage(
  slot: PlannedPrompt,
  brief: Brief,
): Promise<Buffer> {
  const { width, height } = pixelSize(slot.generateRatio, 1024);
  const colors = palette(slot.index + (slot.style === "illustration" ? 3 : 0));
  const frame = brief.frames
    ? `<rect x="6%" y="7%" width="88%" height="86%" fill="none" stroke="${colors.ink}" stroke-width="18"/>
       <rect x="9%" y="10%" width="82%" height="80%" fill="none" stroke="${colors.accent}" stroke-width="6"/>`
    : "";
  const shape = brief.centralCopyspace
    ? `<circle cx="16%" cy="22%" r="7%" fill="${colors.accent}"/>
       <rect x="74%" y="70%" width="14%" height="12%" fill="${colors.ink}" opacity="0.8"/>`
    : `<rect x="22%" y="28%" width="56%" height="44%" rx="8" fill="${colors.accent}" opacity="0.9"/>`;
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="${colors.paper}"/>
  ${shape}
  ${frame}
  <text x="50%" y="94%" text-anchor="middle" font-family="Georgia, serif" font-size="${Math.max(18, Math.round(width / 28))}" fill="${colors.ink}" letter-spacing="3">SIMULAZIONE</text>
</svg>`;

  return sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toBuffer();
}

const REJECT_REASONS = [
  "Dita in più sulla mano visibile.",
  "Il volto è deformato.",
  "Oggetti incoerenti sul piano.",
  "C'è del testo illeggibile nello sfondo.",
];

export function fakeVerdict(
  slot: PlannedPrompt,
  brief: Brief,
): { verdict: "keep" | "reject"; reason: string } {
  if (slot.index % 5 === 0) {
    return { verdict: "reject", reason: REJECT_REASONS[slot.index % REJECT_REASONS.length]! };
  }
  if (brief.frames && slot.index % 7 === 0) {
    return { verdict: "reject", reason: "Manca il bordo sul lato inferiore." };
  }
  if (brief.centralCopyspace && slot.index % 6 === 0) {
    return {
      verdict: "reject",
      reason: "Il centro non è vuoto: c'è un soggetto in mezzo.",
    };
  }
  return { verdict: "keep", reason: "Anatomia e composizione coerenti." };
}
