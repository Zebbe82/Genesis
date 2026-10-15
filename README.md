# Lotto

Local web app for unattended microstock image batches. You write an order in Italian, confirm the reading, pick one OpenRouter image model, and leave the job running on the server. It keeps generating until enough images pass a vision cull, then can send the kept JPEGs to PhotoKeyworder.

The interface is Italian. Titles, descriptions, keywords, and generation prompts are English.

## Run

```bash
npm install
cp .env.example .env.local
npm run dev
```

Open [http://127.0.0.1:4317](http://127.0.0.1:4317). The dev server listens on `0.0.0.0:4317`.

There is no login. Do not expose this process to a public network.

Jobs and the SQLite database live in `data/` (`data/lotto.db`, JPEGs under `data/jobs/`). That folder is gitignored.

## Without keys

If `OPENROUTER_API_KEY` is empty, the three models stay selectable and the batch runs in simulation: placeholder JPEGs and a fake keep/reject. Generation and culling do not call OpenRouter.

If `PHOTOKEYWORDER_API_TOKEN` is empty, the manual keyword button and the auto-chain stay in the UI and show a missing-token state. They do not block generation or culling.

## Models

Image generation uses OpenRouter's image API (`POST https://openrouter.ai/api/v1/images`). Parsing, prompt planning, and vision QA use `google/gemini-2.5-flash` on the chat API. One model per job.

| Role | Name | Id |
| --- | --- | --- |
| Photoreal stock | FLUX 3 Image | `black-forest-labs/flux-3-image` |
| Illustration | Recraft V4.1 Pro | `recraft/recraft-v4.1-pro` |
| Frames and copyspace | GPT Image 2.5 Sunburst | `openai/gpt-image-2.5-sunburst` |

If a model cannot emit the requested ratio, Lotto asks for the nearest supported ratio, center-crops with sharp, and runs QA on the cropped file. Ratios that are far from the model's range are called out before start. The safety cap is 3× the number of good images.

## PhotoKeyworder

`lib/photokeyworder.ts` posts kept JPEGs to `https://api.photokeyworder.ai/v1/images/` (documented at https://api.photokeyworder.ai/docs/). Defaults: short title, medium description, compound keywords, brands avoided, no upscaler field (the contract has none). Metadata is written into the JPEG as IPTC/XMP. A CSV of title, description, and importance-ordered keywords is available after a successful run. The ZIP of kept images is available either way.
