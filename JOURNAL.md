# ClothSeeker project journal

The updates to the project: what changed, when, and who did it. Each update has a short summary and a
dated log of the steps in it. The name on an update is whoever wrote its commits in the git history
(`git log --author=…`); a log line names anyone else who added to it.

**Adding to it:** when you finish a piece of work, add a dated line to the log of the update it belongs to,
or start a new update at the top (title, dates, your name, a summary of one to four points).

## Updates

### Fabric choice, password reset and a better local AI planner — 2026-12-07 to 2026-12-08 — Md Shihab Uddin

- Customers choose the fabric (cotton, linen, khadi, muslin, silk, satin, georgette, chiffon, wool blend). Each has its own extra price, the garment's own fabric is included, and the spec sheet names the fabric to cut.
- "Forgot password" and "Reset password" pages with an emailed link. Signed-out visitors can browse, but must sign in to design.
- Local AI planner: Gemma 4 12B on Macs with 16 GB or more did 63 of 64 test requests as asked (Qwen3.5-4B: 42). Option titles are checked against what each option actually changes.
- Commits / PR: `0556b0b`, PR #4

**Log**
- 2026-12-07 — Fabric picker at the top of the Fabric tab; the team sets each garment's fabrics and prices in the template editor.
- 2026-12-07 — Password reset by email (`/forgot-password`, `/reset-password`); the design pages now need sign-in.
- 2026-12-07 — Local planner picks Gemma 4 12B or Qwen3.5-4B by the Mac's memory; a script scores the models on eight requests.
- 2026-12-07 — On a 16 GB Mac: local try-on about 17 s, 3D view about 6 s with a finer mesh.
- 2026-12-08 — PR #4 merged into `main`.

### CI fix, team journal and one main branch — 2026-12-07 — Tonmoy Biswas

- CI had failed since 2026-11-27 because one garment-picture test took longer than 5 s on GitHub's machines; unit tests now get 15 s.
- Added this journal and merged PR #3; the side branch was deleted, so all work is on `main`.
- Commits / PR: `c80e608`, `8de49f3`, PR #3

**Log**
- 2026-12-07 — Journal added (`JOURNAL.md`), linked from the README.
- 2026-12-07 — CI test time limit raised; CI green again (lint, typecheck, unit, integration, build, E2E).
- 2026-12-07 — PR #3 merged; `restructure-ui-models` deleted.

### AI-drawn back for uploaded garments — 2026-12-07 — Tonmoy Biswas

- The back of an uploaded garment is drawn by AI (FLUX.2 klein on Cloudflare) instead of being the front mirrored: the hood seen from behind, no pocket or drawstrings, the same colour bands.
- Each drawing is checked against the front (outline, shape, colours) and used only when it matches; otherwise the mirrored back is kept. Off by default (`GARMENT_BACK_PROVIDER=cloudflare` turns it on).
- Commits / PR: `64f347a`

**Log**
- 2026-12-07 — Back drawn from the front picture, fitted onto the front's size and parts, and checked; two tries, then the mirrored back.
- 2026-12-07 — Drawings showed a mannequin whenever the instruction mentioned one; it no longer does, and 4 of 4 test drawings came out clean.

### Faster AI and better garment cut-outs — 2026-12-04 — Tonmoy Biswas

- AI design box gives 2 ideas a round; "Generate again" gives genuinely different ideas.
- Waiting screens say "AI studio offline" within about 15 s when the AI worker isn't running.
- Photo uploads take 8–15 s instead of up to 99 s; local try-on 30–38 s instead of about 50 s.
- An AI segmentation model (IS-Net) cuts uploaded garments out of their photos, so colours close to the background are no longer lost.
- Commits / PR: `678199e`, `0c329c8`, `ac86e8a`

**Log**
- 2026-12-04 — AI design box: 2 ideas a round, fresher "Generate again", decorations only when asked; faster local try-on.
- 2026-12-04 — "AI studio offline" message; slow Gemini models skipped after 20 s; logo check alongside the photo reading.
- 2026-12-04 — IS-Net cut-out for uploaded garments; back view without copied drawstrings or a pink pocket patch.

### LiveRender: a realistic live mirror (in progress) — 2026-11-28 to 2026-12-04 — Tonmoy Biswas

- Our own small model to make the live mirror's garment look worn, trained on Kaggle.
- The latest model is more accurate than the plain mirror but still blurry, so "Realistic" mode stays off.
- Commits / PR: `f1d5a64`, `c92c676`, `b6a5e34`, `fd5b2a0`, `678199e`

**Log**
- 2026-11-28 — "Make it real" removed from the live mirror; speed test on the device; tools to make training data.
- 2026-11-29 — Trainer and Kaggle runner; WebGPU actually on in the live mirror; a hidden "Realistic" button.
- 2026-12-04 — Warp model and a sharpness check; trained on Kaggle: more accurate than the mirror, still blurry, so it stays off.

### Live site — 2026-11-27 — Tonmoy Biswas

- The store went live at https://clothseeker.vercel.app (Vercel + Supabase, Mumbai).
- Commits / PR: `1790d86`

**Log**
- 2026-11-27 — Deployed on Vercel (Mumbai) with a hosted Supabase project; `pnpm hosted` runs commands and the worker against the live site.

### Drawings, 3D view and local AI — 2026-11-11 to 2026-11-24 — Tonmoy Biswas

- "Your own dress from a drawing": AI turns a sketch into realistic versions to pick from.
- 3D view: turn and zoom any garment or design.
- AI models running on our own Mac: a stand-in planner, faster try-on, body-parts model.
- New look finished; uploaded garments get a back view.
- Commits / PR: PR #1, PR #2

**Log**
- 2026-11-11 — Code restructured: AI providers, vision modules and shared shop UI grouped.
- 2026-11-14 — New look finished; Live mirror button on the design screen; local AI models (stand-in planner, faster try-on, body-parts model).
- 2026-11-15 — Your own dress from a drawing; the local planner's logo check tested (8 of 8).
- 2026-11-16 — 3D view of any garment or design.
- 2026-11-17 — Live mirror follows the body better (RTMPose, MODNet outline).
- 2026-11-24 — Uploaded garments get a back view; steadier live mirror. README (Supabase CLI, contributors) and `.env.example` updated, PRs #1 and #2 merged (Md Shihab Uddin).

### Upload your own dress — 2026-11-02 to 2026-11-08 — Tonmoy Biswas

- Customers upload a photo of a garment and have it made exactly, or customise it; priced by the team through a quote.
- The AI reads the photo (type, parts, colours, style) and the garment is shown on a studio backdrop.
- Try-on runs on our own Mac (CatVTON); the body is measured from the photo, the customer only gives their height.

**Log**
- 2026-11-02 — Try-on on our own Mac (CatVTON); any photo with a person in it accepted, of any size.
- 2026-11-02 — Fit: the customer gives only their height and the body is measured from the photo; every item in XS–XXL.
- 2026-11-02 — Your own dress: make a photo's dress exactly or customise it, shown whole on a studio backdrop.
- 2026-11-05 — "Upload your dress" page; the AI reads the photo (type, parts, colours, style); AI ideas for uploaded garments.
- 2026-11-08 — "Try on" button always in view; local try-on crops around the person and repaints hands in pockets.

### Live try-on mirror and decorations — 2026-10-29 to 2026-11-01 — Tonmoy Biswas

- Live mirror: the camera shows the customer wearing the garment, on the device only.
- Decorations: second colour, outline, borders, taken from another dress, and print/embroidery/sequin finishes.

**Log**
- 2026-10-29 — Body and face detection on the device; try-on photos checked on the device, not by Gemini.
- 2026-10-30 — Live mirror with the real garment; decorations: second colour, outline, mirror, curved borders, taken from another dress, and finishes.
- 2026-11-01 — Live mirror garments wrap the body, move with it and hide the person's own clothes.

### Realistic design screen and men's garments — 2026-10-23 to 2026-10-26 — Tonmoy Biswas

- Design on the real garment photo, with AI style pictures; prints follow folds and shading.
- Garment types (dresses, shirts, panjabis) and Women's/Men's sections.

**Log**
- 2026-10-23 — Design screen on the real dress photo with Fabric, Style, Personalise and AI tabs; garment types; Women's and Men's sections.
- 2026-10-25 — Men's shirts and panjabis; prints over the whole garment and all-over prints that follow the folds.
- 2026-10-26 — AI rounds survive Cloudflare's daily limit; the AI box does only what's asked; IDM-VTON try-on first.

### Team tools, AI design, try-on and quotes (phases 5–8) — 2026-10-09 to 2026-10-11 — Tonmoy Biswas

- Production flow for the team: acceptance, refunds, QC, shipping.
- AI design box, virtual try-on, starting a design from a photo or description, tailoring quotes.
- Disputes, logo flags, AI health, audit log and customer emails.

**Log**
- 2026-10-09 — Phases 5 to 7: production flow, AI design box, try-on, starting from a photo or description, quotes. Decided: full refund for a missed acceptance deadline; quotes valid for 7 days.
- 2026-10-10 — Phase 8: disputes, logo flags, AI health, audit log and customer emails.
- 2026-10-11 — README quick start; AI sample photos for the 15 demo dresses.

### Store basics (phases 0–4) — 2026-10-06 to 2026-10-08 — Tonmoy Biswas

- Single-brand ClothSeeker store: shop, sign-in and roles, Buy Now, admin catalogue and template editor.
- Custom design screen with pricing and print files; checkout with simulated payments and order tracking.

**Log**
- 2026-10-06 — Phases 0 to 3: project skeleton, single-brand store, shop and sign-in, Buy Now, admin catalogue, design screen and print files.
- 2026-10-08 — Phase 4: checkout, simulated payments and order tracking.
