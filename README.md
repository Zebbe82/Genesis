# Genesis

Desktop app for unattended microstock batches. The app runs on the user's computer. There is no central server and no credit ledger.

The interface is Italian. Titles, descriptions, keywords, and generation prompts are English.

On first launch the user pastes two keys. They are saved in the OS user-data folder (`secrets.json`, mode 0600) and are not shown again. They are not compiled into the app.

1. OpenRouter key. It pays for image generation and for culling.
2. PhotoKeyworder token. Keywording is mandatory. A batch will not start without it.

On first use the user picks one output folder. Genesis remembers that folder, and the keyword style, in `settings.json` next to the database. Finished agency JPEGs are written there after keywording and the local 4x upscale. The small JPEG stays the preview.

Before a batch starts, Genesis checks that PhotoKeyworder credits are at least the number of images to keep. Culling happens first. Only the kept images are sent to PhotoKeyworder. If PhotoKeyworder credit runs out mid-batch, already keyworded keeps stay on disk and the rest are not discarded.

## Develop

```bash
npm install
npm run dev
```

The dev server listens on `0.0.0.0:4317`. For a normal desktop run, keys come from the on-screen form, not from the environment. `.env.local` is only a convenience while developing.

Jobs and the SQLite database live in `data/` (`data/lotto.db`), or in `LOTTO_DATA_DIR` when the desktop shell sets it. That folder is gitignored.

## Image providers

Image generation goes through `src/lib/providers`. OpenRouter is the only provider. Adding another one later means a new module in that folder, one entry in `catalog.ts`, and one more field in `src/lib/secret-fields.ts`. Prompts, aspect ratio, culling, and PhotoKeyworder stay as they are. Culling keeps using the OpenRouter key.

The aspect ratio sent to OpenRouter is the nearest ratio that model accepts, never `auto`. If that is not the ratio the user chose, Genesis center-crops and resizes to the chosen ratio. The long side is chosen in the form, from 1200 to 1500 pixels, and is never a 2K request.

Culling prefers `x-ai/grok-4-fast` with reasoning disabled, and falls back to `google/gemini-2.5-flash`. The preview is resized to a long edge of about 1024 pixels. Parsing and prompt planning use `google/gemini-2.5-flash`.

| Role | Name | Id | Price shown |
| --- | --- | --- | --- |
| Photoreal stock | FLUX 3 | `black-forest-labs/flux-3-image` | 0.07 USD at 1.5K (the tier Genesis sends; the 2K list price is 0.10) |
| Illustration | Recraft V4.1 Pro | `recraft/recraft-v4.1-pro` | 0.21 USD flat |
| Frames and copyspace | GPT Image 2.5 | `openai/gpt-image-2.5-sunburst` | about 0.16 USD, token estimate |
| Illustration | Recraft V4.1 Flash | `recraft/recraft-v4.1-flash` | 0.007 USD flat |
| Photoreal stock | FLUX 3 Klein | `black-forest-labs/flux-3-image-klein` | 0.009 USD flat at 1K |
| Photoreal stock | Seedream 5 Flash | `bytedance-seed/seedream-5-0-flash` | 0.018 USD flat at 1K |
| Photoreal stock | Nano Banana | `google/gemini-3.1-flash-image` | about 0.067 USD at 1K, from Google's 1120 output tokens at 60 USD per million |

PhotoKeyworder is `POST https://api.photokeyworder.ai/v1/images/` (https://api.photokeyworder.ai/docs/). Defaults: short title, medium description, brands avoided. The documented field `compound_keywords` is `0` for single words (the Genesis default) or `1` for compound keywords. Metadata is written into the JPEG as IPTC/XMP.

## Desktop

The shell is Electron, in `desktop/`. It starts the local Next server, points the window at `127.0.0.1`, and stores keys under the OS user-data directory. Normal use does not set `LOTTO_SERVER_URL`.

```bash
npm install
npm install --prefix desktop
npm run desktop
```

Windows portable exe and NSIS installer, and macOS dmg and zip:

```bash
npm run dist:win
npm run dist:mac
```

Run those from `desktop/` after `npm install`. The build bundles the local server and, for the Windows portable, the local upscaler (`upscayl-bin.exe`, `vcomp140.dll`, and the 4xNomos8kSC model). Those binaries are staged at build time and are not committed. It does not embed keys. On Linux, the NSIS installer needs Wine; the portable exe builds without it. macOS packages are built on a Mac.
