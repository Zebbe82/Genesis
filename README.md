# Genesis

Desktop app for unattended microstock batches. The app runs on the user's computer. There is no central server and no credit ledger.

The interface is English. Titles, descriptions, keywords, and generation prompts are English.

Genesis is for PhotoKeyworder users. On launch, if no PhotoKeyworder API key is saved, the app shows a login screen and does not open the batch form. The key is checked with an empty `POST` to PhotoKeyworder (a missing image means the key is valid; 401 or 403 means it is not). A verified key is saved in the OS user-data folder (`secrets.json`, mode 0600) and is not shown again. Later launches open directly. The header badge “PhotoKeyworder account active” can sign out or switch keys. The OpenRouter key is entered in the sidebar. Neither key is compiled into the app.

The desktop layout is a studio: the batch form stays in a left sidebar, and the right side shows a live preview before a batch starts, then a three-step progress header (generate and cull, bulk keywording, then 4x upscale or native export) with the image grid. Uncheck 4x AI Upscale before export to write native-resolution JPEGs with embedded keywords. A custom prompt is optional. When it is blank, Genesis writes varied prompts for the chosen theme. Visual style, lighting, framing, people, and copy space are stored on the job and written into every prompt.

1. PhotoKeyworder token. Keywording is mandatory. A batch will not start without it.
2. OpenRouter key. It pays for OpenRouter image generation and for culling. Midjourney generation uses the client's own subscription instead, and still needs OpenRouter for the judge.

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

Image generation goes through `src/lib/providers`. OpenRouter uses its API key. Midjourney uses the signed-in desktop window on this computer: there is no Midjourney API key and no proxy. Prompts, aspect ratio, culling, and PhotoKeyworder stay as they are. Culling keeps using the OpenRouter key. Midjourney jobs return four image files, which the same Argon judge ranks. A batch keeps launching jobs, up to the selected 1–5 concurrency, until the kept-image target is filled.

The aspect ratio sent to OpenRouter is the nearest ratio that model accepts, never `auto`. If that is not the ratio the user chose, Genesis center-crops and resizes to the chosen ratio. The long side of the delivered file is chosen in the form, from 1200 to 1500 pixels. Qwen Image 2.1 Turbo, Qwen Image 3, and Seedream 5.0 Lite are asked for 2K, because those endpoints accept 2K and bill it at the listed price. Models with no resolution control are not sent one.

The form can run 1, 2, 4, 8, or 10 generations at once (default 2). Each wave launches only as many images as are still needed, and drops to one at a time when two or fewer remain. A prompt that culling rejects twice is abandoned. Upscale stays at two concurrent 4x Nomos8k processes.

Culling is Automatic (AI judge) or Manual (review yourself). Automatic mode runs a prompt-blind 2-of-3 jury: Gemini 3.8 Flash and Qwen3 VL vote together, and GPT-5.4 Mini breaks a tie (then GPT-5.6 Luna and Claude Haiku). The judge sees the image, the requested style, the people rule, and the short category subject. It does not see the generation prompt. A normal grip that hides a finger behind a cup or pan is kept. A real extra, fused, or melted hand is rejected. Manual mode keeps every generation for review and does not write the destination JPEGs until you send the kept images through PhotoKeyworder and export. Paws, fur, folds, shadows, leaves, food shapes, and cutlery tines are not hands. A fork with tines on both ends is rejected. Food stays fresh and appetizing unless the prompt asks for decay, and dramatic food light is studio rim light rather than chiaroscuro. A custom prompt on a category keeps both, so Cat plus chef stays a cat chef in every scene. The batch header has New Batch, All Batches, and a recent-batch switcher. A check is about 0.0004 USD. Quirky concepts are kept when the execution is sound. PhotoKeyworder runs only after generation finishes, 10 images at a time, then the optional 4x upscale. A batch can be stopped during generation. Themes are alphabetical, with Custom Theme / Prompt first. Good images to keep accepts 1 to 1000. Higher variety mixes classic scenes with ironic and out-of-context ones. Illustration and 3D prompts strip photographic wording and repeat the medium at both ends. Scene lines are written in parallel by Gemini 3.8 Flash, GPT-5.6 Luna, Qwen3 VL, and GPT-5.4 Mini, then interleaved. Temporary OpenRouter and PhotoKeyworder failures retry, then fail over. The preview is resized to a long edge of about 1024 pixels. Parsing uses `google/gemini-2.5-flash`. A saved model id that is no longer in the list falls back to Krea 2 Medium Turbo. The visual-style control chooses a photograph, an illustration, or a 3D render. No People keeps hands, gloves, and limbs out of the prompt.

| Role | Name | Id | Price shown |
| --- | --- | --- | --- |
| Photoreal stock | GPT Image 2.5 Sunburst | `openai/gpt-image-2.5-sunburst` | about 0.009 USD, Medium |
| Photoreal stock | Krea 2 Medium Turbo | `krea/krea-2-medium-turbo` | about 0.015 USD, Fast (default) |
| Photoreal stock | Qwen Image 2.1 Turbo | `qwen/qwen-image-2.1-turbo` | 0.018 USD at 2K, Fast |
| Photoreal stock | Riverflow V2.5 Fast | `sourceful/riverflow-v2.5-fast` | 0.026 USD, Fast |
| Photoreal stock | Qwen Image 3 | `qwen/qwen-image-3` | 0.030 USD at 2K, Medium |
| Photoreal stock | Recraft V4.1 | `recraft/recraft-v4.1` | 0.035 USD, Medium |
| Photoreal stock | Seedream 5.0 Lite | `bytedance-seed/seedream-5-0-lite` | 0.035 USD at 2K, Fast |
| Photoreal stock | Microsoft MAI-Image 2.6 | `microsoft/mai-image-2.6` | about 0.039 USD, Slow |
| Photoreal stock | Nano Banana | `google/gemini-2.5-flash-image` | about 0.039 USD, Fast |
| Photoreal stock | Grok Imagine 2.0 | `x-ai/grok-imagine-image-2.0` | 0.060 USD, Medium |
| Photoreal stock | Nano Banana 2 | `google/gemini-3.1-flash-image` | about 0.069 USD, Fast |

When OpenRouter returns HTTP 402 or an insufficient-credits error, the batch stops with “Credito OpenRouter esaurito. Ricarica il tuo account su openrouter.ai/settings/credits per continuare.” PhotoKeyworder credit exhaustion stops keywording with “Credito PhotoKeyworder esaurito. Ricarica il tuo account su photokeyworder.ai.”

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
