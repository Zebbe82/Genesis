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

The development and production scripts listen on `127.0.0.1:4317`. Open `http://127.0.0.1:4317` directly in the browser to start a local session. Electron creates its own session for the desktop window and authenticates its local bridge calls. For desktop use, enter the provider keys in Connections. The development server also supports `.env.local`.

Jobs and the SQLite database live in `data/` (`data/lotto.db`), or in `LOTTO_DATA_DIR` when the desktop shell sets it. That folder is gitignored.

## Image providers

Version 0.1.24 adds Background: Auto, In a setting, Isolated on white, and Isolated on black. The choice is remembered and snapshotted into each batch. Auto only isolates suitable standalone subjects; environment-dependent categories and activities retain their setting. The resolved background is saved per prompt and passed to the active judge as a requested attribute, without exposing the generation prompt. Older batches retain their original setting and prompts.

Midjourney concurrency is an upper limit. Each series reserves its possible keeps until generation and judging have both finished; another job starts only when kept images plus outstanding reservations cannot fill the target. This avoids speculative extra jobs while the judge is busy. A finished batch replaces the percentage bar with DONE only after keywording and JPEG delivery are complete, without a popup.

Automatic scene planning applies to every preset category. Writers are asked for one English sentence of at most 28 words, starting with a concrete, visually recognizable category subject. Overlong and weakly related drafts are filtered before image generation; a category label appended to an unrelated activity is not sufficient. The final prompt adds the medium once, concise composition and lighting, and the requested people, copy-space and crop constraints. Exact custom prompts are preserved. Classic and Varied stay realistic; Creative adds visual jokes; Weird / Paradox allows absurd scales and role reversals while keeping the category central. Christmas includes Santa Claus as well as trees, decorations, markets and gifts; No People uses objects such as Santa figurines.

Generation prompts are descriptive only: subject, action, setting and selected visual attributes. No automatic anatomy instructions, corrective quality checklists, text/logo/watermark prohibitions, generic food-quality sentences or repeated negative medium locks are appended. Requested borders, copy space and crop margins are described as composition, without pipeline instructions. Anatomical and structural checks belong to the judge; explicit user-authored custom text is preserved.

Human photo scenes vary stock portrait framing, pose, expression and gaze inside the scene writer's existing requests. Auto framing uses shuffled portrait/action decks and respects framing already described in the scene. Close-up, head-and-shoulders, waist-up, three-quarter, full-length and environmental portraits are mixed where appropriate. Folded arms, hands in pockets and similar posed details are reserved for compatible subjects and actions; they are not appended to people already using their hands. Explicit framing choices, custom pose instructions and No People take precedence. Animal characters and Santa figurines do not trigger human portrait framing. Different visible human poses may survive concept deduplication; light or angle changes alone still do not create a new concept. This adds no extra AI calls and does not change image aspect ratio.

Image generation goes through `src/lib/providers`. OpenRouter uses its API key. Midjourney uses the signed-in desktop window on this computer: there is no Midjourney API key and no proxy. Prompts, aspect ratio, culling, and PhotoKeyworder stay as they are. Culling keeps using the OpenRouter key. Midjourney jobs return four image files, which the selected judge ranks. A batch keeps launching jobs, up to the selected 1–5 concurrency, until the kept-image target is filled.

The aspect ratio sent to OpenRouter is the nearest ratio that model accepts, never `auto`. If that is not the ratio the user chose, Genesis center-crops and resizes to the chosen ratio. New batches preserve generated resolution by default, with a crop only when the requested aspect ratio differs. Midjourney uses its SD/HD control and is never silently resized to 1200–1500 pixels. OpenRouter exposes the optional 1200–1500 px local resize under Advanced production; this does not change the resolution requested from the model. Existing batches retain their stored resize setting. Qwen Image 2.1 Turbo and Qwen Image 3 are asked for 2K, because those endpoints accept 2K and bill it at the listed price. Models with no resolution control are not sent one.

The form can run 1, 2, 4, 8, or 10 generations at once (default 2). Each wave launches only as many images as are still needed, and drops to one at a time when two or fewer remain. A prompt that culling rejects twice is abandoned. Upscale stays at two concurrent 4x Nomos8k processes.

Culling is Automatic (AI judge) or Manual (review yourself). Automatic mode uses a prompt-blind Carbon global quality check, with one optional targeted second look and GPT-6 Astra only as a technical fallback. The judge sees the image, the requested style, the people rule, and the short category subject. It does not see the generation prompt. A normal grip that hides a finger behind a cup or pan is kept. A real extra, fused, or melted hand is rejected. Manual mode keeps every generation for review and does not write the destination JPEGs until you send the kept images through PhotoKeyworder and export. Paws, fur, folds, shadows, leaves, food shapes, and cutlery tines are not hands. A fork with tines on both ends is rejected. Food stays fresh and appetizing unless the prompt asks for decay, and dramatic food light is studio rim light rather than chiaroscuro. A custom prompt on a category keeps both, so Cat plus chef stays a cat chef in every scene. The batch header has New Batch, All Batches, and a recent-batch switcher. The displayed QA budget is roughly $0.001 per look, not a flat per-image price. Quirky concepts are kept when the execution is sound. PhotoKeyworder runs only after generation finishes, 10 images at a time, then the optional 4x upscale. A batch can be stopped during generation. Themes are alphabetical, with Custom Theme / Prompt first. Good images to keep accepts 1 to 1000. Higher variety mixes classic scenes with ironic and out-of-context ones. Illustration and 3D prompts strip photographic wording and name the medium once. Scene lines are written in parallel by Gemini 3.8 Flash, GPT-5.6 Luna, Qwen3 VL, and GPT-5.4 Mini, then interleaved. Temporary OpenRouter and PhotoKeyworder failures retry, then fail over. The preview is resized to a long edge of about 1024 pixels. Parsing uses `google/gemini-2.5-flash`. A saved model id that is no longer in the list falls back to Qwen Image 2.1 Turbo. The visual-style control chooses a photograph, an illustration, or a 3D render. No People keeps hands, gloves, and limbs out of the prompt.

OpenRouter has five image models, ordered by the configured cost per image (token-based prices remain estimates). Midjourney is selected separately and uses the client’s subscription, with four images per job.

| Role | Name | Id | Price shown |
| --- | --- | --- | --- |
| Photoreal stock | GPT Image 2.5 Sunburst | `openai/gpt-image-2.5-sunburst` | about 0.009 USD, Medium |
| Photoreal stock | Qwen Image 2.1 Turbo | `qwen/qwen-image-2.1-turbo` | 0.018 USD at 2K, Fast (default) |
| Photoreal stock | Qwen Image 3 | `qwen/qwen-image-3` | 0.030 USD at 2K, Medium |
| Photoreal stock | Grok Imagine 2.0 | `x-ai/grok-imagine-image-2.0` | 0.060 USD, Medium |
| Photoreal stock | Nano Banana 2 | `google/gemini-3.1-flash-image` | about 0.069 USD, Fast |

When OpenRouter returns HTTP 402 or an insufficient-credits error, the batch stops with “Credito OpenRouter esaurito. Ricarica il tuo account su openrouter.ai/settings/credits per continuare.” PhotoKeyworder credit exhaustion stops keywording with “Credito PhotoKeyworder esaurito. Ricarica il tuo account su photokeyworder.ai.”

PhotoKeyworder is `POST https://api.photokeyworder.ai/v1/images/` (https://api.photokeyworder.ai/docs/). Defaults: short title, medium description, brands avoided. The documented field `compound_keywords` is `0` for single words (the Genesis default) or `1` for compound keywords. Metadata is written into the JPEG as IPTC/XMP.

## Desktop

### Quality-check budget

The Culling / AI judge dropdown offers Argon or manual culling in public builds. Private admin builds expose the nine test judges listed below. The selection is remembered and frozen into each new batch; both looks use that same judge, without automatic switching. The batch log and diagnostics identify the selected model. Legacy batches retain their recorded judge IDs, even when that model is no longer selectable. Approximate budgets and token rates are labelled estimates; admin results show actual charges separately.

Every image gets a global inspection by its selected judge of anatomy, proportions, objects, supports, perspective, reflections, topic and style. The response is compact JSON: decision, localized defect/reason, optional focus box, ranking score and composition tag. A clear keep or reject takes one request (up to 1200 output tokens). Reasoning is bounded to low effort on the first look and medium on the optional second look. A doubtful image gets one second look at the full frame plus at most one cropped detail, using up to 1800 output tokens. A technical or malformed-response failure can use that same second request as a single recovery attempt, without a model cascade. Request limits are 35 seconds then 25 seconds, with a shared 60-second budget per image; these are limits, not measured normal latency.

Automatic culling has no manual-review queue. After the optional second look, visual doubts resolve to keep or reject; an unresolved visual doubt is rejected with a neutral quality-uncertainty reason, without inventing an anatomical or physical defect. Complete JSON responses accept harmless code fences, equivalent verdict fields and different clean wording. Partial JSON, contradictions and technical errors never become automatic keeps. After one bounded recovery attempt, a persistent technical failure stops new generation and displays Quality check failed, with a specific invalid-response or timeout message when known. Existing images and valid results are retained. Manual culling remains a separate explicit mode.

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

Each batch writes `_log_<date>_<batch-id>.log` in its export folder (local job folder fallback if unavailable), including culling mode, verdicts, main warnings/errors and delivery transitions. Technical QA failures are shown as yellow Not judged and never count as automatic keeps. Native previews appear as `genesis-<batch-id>-<image-id>.jpg` during generation; rejected previews are removed and kept previews are replaced in place after keywording and optional upscale. Previews do not count as final exports.

Midjourney safety budgets account for the maximum keeps per four-image job, rounded to whole jobs. Pending jobs reserve possible keeps until judging finishes, so the concurrency setting is an upper bound. A batch that stops below its keep target is reported as incomplete with a specific reason, never as complete.

Midjourney transfer debugging: the batch log records accepted remote job IDs, completion, per-slot CDN/download results and local saves. Downloads use the logged-in Electron session (including cookies), bounded session/page fallbacks and PNG/JPEG/JPG/WebP candidates. Transfer retries reuse the accepted job; they do not submit another paid generation. Files are saved and inserted independently, so one corrupt file does not hide the other images. Missing local previews return a clear error and can be retried. Download diagnostics on a batch exports version/runtime information, counts and file readability without API keys, cookies, bridge tokens, prompts or image bytes.

For MJ batches with no local images, Genesis distinguishes waiting for MJ, downloading completed results, saving previews and unavailable transfers instead of always saying the first image is generating. The batch overview can preview a locally saved pending or rejected image when no Keep exists; thumbnail selection never changes a verdict.

Version 0.1.26 replaces the scrolling single-column sidebar with two configuration panels: Content & style and Generation & delivery. Advanced controls are collapsible, the keep target remains at the top, and Connections contains the API key/session controls. Above 1440 CSS pixels a batch gallery sits to the right; narrower windows show it below the form. Below 720 CSS pixels the configuration stacks into one column. Image grids follow available container width. The OpenRouter model dropdown remains compact, and enlarged images close by clicking the image or pressing Esc.

## Version 0.1.28 client release

The customer interface follows the two-column 0.1.26 layout. Experimental laboratory routes, sample creation, parallel comparisons and judge selection have been removed. Historical sample data is preserved but excluded from the customer batch list. Stored test-judge preferences cannot change the production judge.

The selected visual theme is Steel Blue, with a muted #86a5c2 accent. The keep target uses a full-width slider plus exact numeric entry from 1 to 1000. Its scale gives smaller batches more space; arrow keys move by one image, Page Up/Down by ten, and Home/End select the limits. Both controls use the same saved batch setting.

Automatic culling uses Carbon (google/gemini-4-carbon). A valid Keep or Reject is final. A visual doubt may receive one Carbon detail pass with the full frame. Technical errors, timeouts or invalid responses fall back once to GPT-6 Astra (openai/gpt-6-astra); invalid shared credentials and exhausted credit stop without further paid requests. The entire inspection has a 60-second upper bound. Failure of both models yields yellow Not judged and stops new generation, never Keep. Manual culling remains available.

Actual culling charges come from OpenRouter usage.cost and generation.total_cost, including billed failed responses and backup calls. Missing charges stay explicitly incomplete. List prices for the five image generators and two internal judges come from the API, with timestamps and cached/unavailable status; they are not used to estimate the actual culling bill.

Midjourney retains its persistent authenticated session and bounded same-job download recovery. Work windows and CDN loading/verification remain hidden until the user explicitly presses Connect Midjourney, Show Midjourney or Open verification window. Cloudflare is completed by the user in the shared browser session. No background download may show or focus a window, including when the website itself displays a challenge. Web security remains enabled and an accepted paid job is never regenerated by transfer retries.

Release validation covers mocked generation/culling/delivery, Carbon/Astra failures and costs, live previews/counters, native Sharp/ExifTool, and background-window behavior. The packaged server was exercised on Windows 10 Pro 22H2; responsive UI checks cover Full HD, 2560x1440, 3840x2160 and a 1536x864 effective viewport. Real Midjourney/Cloudflare behavior on the partner's Windows 11 machine still requires the partner's account and machine; these local checks do not certify that integration.
