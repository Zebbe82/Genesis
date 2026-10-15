# Lotto

Desktop app for unattended microstock batches. The Windows and Mac app is a window. It sends the order and shows the images. OpenRouter and PhotoKeyworder are called only by the server Luca runs.

The interface is Italian. Titles, descriptions, keywords, and generation prompts are English.

People who use the app do not install git, npm, or a terminal, and they never enter API keys. Reinstalling the app does not add credit.

## Server

The Next.js server holds the keys and the credit balance. Keys stay in the server environment. They are not compiled into the desktop app.

```bash
npm install
cp .env.example .env.local
npm run dev
```

The dev server listens on `0.0.0.0:4317`. There is no login. Do not expose this process to a public network.

Jobs, the SQLite database, and the credit balance live in `data/` (`data/lotto.db`). That folder is gitignored. The account starts at zero. Generation, each culling call, and each PhotoKeyworder image take one credit and are refused at zero. Nothing in the desktop app can raise the balance.

On the server, add credit with:

```bash
npx tsx scripts/grant-credit.ts 100
```

There is no payment form in this version.

Image generation uses OpenRouter (`POST https://openrouter.ai/api/v1/images`). The `aspect_ratio` sent is the ratio the user chose, such as `3:2` or `32:9`. The server never sends `auto`. If the file comes back a different shape, it is center-cropped to the chosen ratio. Parsing, prompt planning, and vision QA use `google/gemini-2.5-flash`. One image model per job.

| Role | Name | Id |
| --- | --- | --- |
| Photoreal stock | FLUX 3 Image | `black-forest-labs/flux-3-image` |
| Illustration | Recraft V4.1 Pro | `recraft/recraft-v4.1-pro` |
| Frames and copyspace | GPT Image 2.5 Sunburst | `openai/gpt-image-2.5-sunburst` |

PhotoKeyworder is `POST https://api.photokeyworder.ai/v1/images/` (https://api.photokeyworder.ai/docs/). Defaults: short title, medium description, compound keywords, brands avoided. The contract has no upscaler field. Metadata is written into the JPEG as IPTC/XMP. A CSV is available after keywording. The ZIP of kept images is available either way.

## Desktop

The shell is Electron, in `desktop/`. The same build config lists a Windows portable exe and an NSIS installer, plus macOS dmg and zip. The packaged files are the window only: no server, no keys, no credit counter.

On Windows, from `desktop`:

```bat
npm install
set LOTTO_SERVER_URL=https://your-lotto-server
npm run dist:win
```

`LOTTO_SERVER_URL` is the public address of the server, not a key. The installer and the portable exe are written to `desktop\dist`.

On a Mac, `npm run dist:mac` in `desktop` builds the macOS dmg and zip from that same config.
