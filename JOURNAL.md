# ClothSeeker project journal

The major updates to the project: what changed, when, and who did it.

## How to add an entry

- Add an entry for each **major update**: a new feature, a release, a big fix or a decision. Not for every day of work.
- Put the newest entry at the top, under **Updates**.
- Keep it short: what changed for customers or the team, not every file.

```markdown
### <title> — YYYY-MM-DD — <name>

- What changed, in one to four points.
- Commits / PR: `abc1234`, PR #…
```

> The entries up to December 2026 were filled in from the git history. The dates are commit dates and
> `<name>` is a placeholder: replace the names and correct the dates where needed.

## Updates

### AI-drawn back for uploaded garments — 2026-12-07 — <Md Shihab Uddin>

- The back of an uploaded garment is drawn by AI (FLUX.2 klein on Cloudflare) instead of being the front mirrored: the hood seen from behind, no pocket or drawstrings, the same colour bands.
- Each drawing is checked against the front (outline, shape, colours) and used only when it matches; otherwise the mirrored back is kept. Off by default (`GARMENT_BACK_PROVIDER=cloudflare` turns it on).
- Commits / PR: `64f347a`

### Faster AI and better garment cut-outs — 2026-12-04 — <name>

- AI design box gives 2 ideas a round; "Generate again" gives genuinely different ideas.
- Waiting screens say "AI studio offline" within about 15 s when the AI worker isn't running.
- Photo uploads take 8–15 s instead of up to 99 s; local try-on 30–38 s instead of about 50 s.
- An AI segmentation model (IS-Net) cuts uploaded garments out of their photos, so colours close to the background are no longer lost.
- Commits / PR: `678199e`, `0c329c8`, `ac86e8a`

### LiveRender: a realistic live mirror (in progress) — 2026-11-28 to 2026-12-04 — <name>

- Our own small model to make the live mirror's garment look worn, trained on Kaggle.
- The latest model is more accurate than the plain mirror but still blurry, so "Realistic" mode stays off.
- Commits / PR: `f1d5a64`, `c92c676`, `b6a5e34`, `fd5b2a0`, `678199e`

### Live site — 2026-11-27 — <Md Shihab Uddin>

- The store went live at https://clothseeker.vercel.app (Vercel + Supabase, Mumbai).
- Commits / PR: `1790d86`

### Drawings, 3D view and local AI — 2026-11-14 to 2026-11-24 — <name>

- "Your own dress from a drawing": AI turns a sketch into realistic versions to pick from.
- 3D view: turn and zoom any garment or design.
- AI models running on our own Mac: a stand-in planner, faster try-on, body-parts model.
- New look finished; uploaded garments get a back view.
- Commits / PR: PR #1, PR #2

### Upload your own dress — 2026-11-02 to 2026-11-08 — <Md Shihab Uddin>

- Customers upload a photo of a garment and have it made exactly, or customise it; priced by the team through a quote.
- The AI reads the photo (type, parts, colours, style) and the garment is shown on a studio backdrop.
- Try-on runs on our own Mac (CatVTON); the body is measured from the photo, the customer only gives their height.

### Live try-on mirror and decorations — 2026-10-29 to 2026-11-01 — <name>

- Live mirror: the camera shows the customer wearing the garment, on the device only.
- Decorations: second colour, outline, borders, taken from another dress, and print/embroidery/sequin finishes.

### Realistic design screen and men's garments — 2026-10-23 to 2026-10-26 — <name>

- Design on the real garment photo, with AI style pictures; prints follow folds and shading.
- Garment types (dresses, shirts, panjabis) and Women's/Men's sections.

### Team tools, AI design, try-on and quotes (phases 5–8) — 2026-10-09 to 2026-10-11 — <Md Shihab Uddin>

- Production flow for the team: acceptance, refunds, QC, shipping.
- AI design box, virtual try-on, starting a design from a photo or description, tailoring quotes.
- Disputes, logo flags, AI health, audit log and customer emails.

### Store basics (phases 0–4) — 2026-10-06 to 2026-10-08 — <Tonmoy Biswas>

- Single-brand ClothSeeker store: shop, sign-in and roles, Buy Now, admin catalogue and template editor.
- Custom design screen with pricing and print files; checkout with simulated payments and order tracking.
