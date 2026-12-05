# NayPict Design System Direction

> Purpose: Personal archival gallery & exhibition space where photography and video frames stay central, and every control steps back until needed.

Reading this as: Archival visual gallery & self-hosted media studio for creators and collectors, with a quiet editorial exhibition voice, dial `ENERGY 1 / RHYTHM 2 / MOTION 1`.

## Dials

- **ENERGY 1 (Calm):** Chrome recedes behind imagery. Typography is direct, unadorned, and scannable without promotional noise or neon chrome.
- **RHYTHM 2 (Balanced with deliberate breaks):** Full-bleed exhibition landing (`/`) -> edge-to-edge chronological masonry (`/photos`, `/albums`, `/map`) -> restrained utilitarian tables/ledgers in admin workspaces (`/admin`, `/storage`, `/settings`).
- **MOTION 1 (Purposeful & restrained):** Feedback only on direct user interaction (hover/press, lightbox zoom/dismiss, drawer entry). Zero continuous idle pulses/bounces; all non-essential motion pauses under `prefers-reduced-motion: reduce`.

## Color Palette (Core Neutrals + 1 Deliberate Accent + Statuses)

- **Surfaces & Ink (Light Mode):**
  - `--background`: `#ffffff` / `oklch(1 0 0)`
  - `--muted`: `oklch(0.968 0 0)` (`#f4f4f5`)
  - `--foreground`: `oklch(0.145 0 0)` (`#171717`)
  - `--muted-foreground`: `oklch(0.44 0 0)` (`#52525b` — 7.03:1+ AA pass on `--muted` and 7.73:1 on `--background`)
- **Surfaces & Ink (Dark Mode):**
  - `--background`: `oklch(0.145 0 0)`
  - `--card` / `--popover`: `oklch(0.205 0 0)`
  - `--muted`: `oklch(0.269 0 0)`
  - `--foreground`: `oklch(0.985 0 0)`
  - `--muted-foreground`: `oklch(0.715 0 0)` (7.31:1+ AA pass on dark canvas)
- **Deliberate Single Accent (Darkroom Warm Amber `#b45309` light / `#f59e0b` dark):** Reserved for active filter indicators, cover selection highlights, and active location/focus markers.
- **Semantic Statuses:** Active/Success emerald (`#047857` / `-700` light, `-300`/`-400` dark), Video/Info sky (`#0369a1` / `-800` light), Warning ochre (`#92400e` on light tint), Destructive crimson (`#b91c1c`).
- **Theme Policy:** Honor saved user preference (`localStorage` / `theme` cookie), falling back to OS `prefers-color-scheme`; both Light and Dark modes are fully supported and accessible via the sidebar switcher.

## Typography & Motif

- **Primary Sans (`--font-sans`):** `Geist`, chosen for neutral geometric legibility alongside high-resolution imagery without competing letterforms.
- **Technical Monospace (`--font-mono`):** Standard OS monospace stack (`ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`) paired with `tabular-nums`, reserved strictly for EXIF telemetry, IP addresses, SHA hashes, filenames, and `<kbd>` shortcuts.
- **Identity Motif:** Tactile darkroom contact-sheet framing — dark-scrimmed caption overlays directly over photographs, tabular EXIF specs, and concise status labels free of emojis or decorative bullets.

## Purpose Log for Visual Techniques (R-31)

- **Glassmorphism (`backdrop-blur`, capped at <=2 surfaces per viewport):** Used exclusively on floating chrome directly overlapping scrolling imagery (landing dock pill, sticky `/photos` header, viewer close/toolbar controls, and map toolbar pills) so labels stay legible over bright frames without opaque slabbing.
- **Shadows:** Applied only to elevate floating layers (`DropdownMenu`, `Dialog`, map polaroid card, `MobileBottomNav`) above canvas content; flat bordered containers everywhere else.
- **Scrims Over Photography:** Album cards and gallery overlays use subtle edge gradients (`from-black/80` / solid dark pills) so overlay text and icons exceed WCAG AA regardless of image brightness.
- **Touch Targets & Navigation:** Minimum `44×44px` hit areas with `>= 8px` separation on touch screens, bottom-nav clearance (`pb-24 md:pb-8`) across scrollable pages, and responsive breakpoints covering mobile (`< 640px`), tablet (`640–1024px`), and desktop (`>= 1024px`).
