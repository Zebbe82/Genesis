import { exiftool } from "exiftool-vendored";

let closing = false;

function closeOnExit(): void {
  if (closing) return;
  closing = true;
  process.once("beforeExit", () => {
    void exiftool.end();
  });
}

export async function writeStockMetadata(
  file: string,
  meta: { title: string; description: string; keywords: string[] },
): Promise<void> {
  closeOnExit();
  const keywords = meta.keywords
    .map((keyword) => keyword.trim())
    .filter(Boolean)
    .slice(0, 50)
    .map((keyword) => keyword.slice(0, 64));

  await exiftool.write(
    file,
    {
      Title: meta.title,
      ObjectName: meta.title,
      Description: meta.description,
      Keywords: keywords,
    } as Parameters<typeof exiftool.write>[1],
    { writeArgs: ["-overwrite_original", "-codedcharacterset=utf8"] },
  );
}
