# Pensieve

A calm writing environment with an AI partner that helps you think deeper — without doing the writing for you.

## How Pensieve Works

Each note has three tabs arranged as a natural workflow:

1. **Collect** (`amber`) — Gather articles, notes, quotes, compressed images, and fragments. Paste material to extract and append structured key points non-destructively (with 1-click Undo), or click **Extract & organize**.
2. **Think** (`sage`) — On-demand structured reflection (`Generate Reflection` / `Refresh`) powered by Claude Sonnet 5.5. Detects when Collect or Write notes change since the last reflection.
3. **Write** (`coral`) — Distraction-free TipTap rich markdown editor informed by your gathered material.

Click **Assistant** (bottom-right) at any time to converse with Pensieve across your Collect notes, Think reflection, and Write draft.

## Keyboard Shortcuts

- `Cmd+1` / `Cmd+2` / `Cmd+3` — Switch between Collect, Think, and Write
- `Cmd+Shift+F` — Toggle Focus Mode (`Esc` or **Exit Focus** pill to exit)
- `Cmd+K` — Insert, edit, or remove a link
- `Cmd+B` / `Cmd+I` — Bold / Italic

## Local Development

```bash
npm install
cp .env.example .env   # add ANTHROPIC_API_KEY
npm run start          # runs local API server (port 3001) + Vite dev server (port 5173)
```

- When Supabase variables are omitted in `.env`, Pensieve runs completely offline via `localStorage` and bypasses auth/paywall gates.
- AI models default to `claude-sonnet-5-5` (Assistant & Think) and `claude-haiku-5-5` (Collect extraction), overridable via `ANTHROPIC_SONNET_MODEL` and `ANTHROPIC_HAIKU_MODEL`.
- Local server endpoints (`/api/chat`, `/api/mirror`, `/api/extract`, `/api/save`, `/api/subscription-status`, `/api/health`) match Vercel serverless functions in `api/`.

## Scripts

- `npm run dev` — Start Vite frontend (`http://localhost:5173`)
- `npm run server` — Start local Node API server (`http://localhost:3001`)
- `npm run start` — Start both API server and Vite
- `npm run build` — Type-check (`tsc -b`) and build production bundle (`vite build`)
- `npm run lint` — Run ESLint
- `npm run dev:desktop` / `npm run build:desktop` — Run or bundle the Tauri desktop app

## Desktop App (Tauri)

The Tauri backend in `src-tauri/` reads your Anthropic API key from `~/.pensieve/config.json`, `ANTHROPIC_API_KEY`, or optional build-time `PENSIEVE_BUNDLED_API_KEY` (or `.api_key`), and exposes **Desktop Settings** in the top settings bar to configure your API key and Obsidian vault path (`PENSIEVE_VAULT_PATH`).

## macOS Releases & Auto-Updates

- **Installing from GitHub Releases:** Download `*_aarch64.dmg` (Apple Silicon M1/M2/M3/M4) or `*_x64.dmg` (Intel) from the repository's **Releases** page, drag **Pensieve.app** to **Applications**, and on first launch of an unsigned build allow it once via **System Settings → Privacy & Security → Open Anyway** (or `xattr -cr /Applications/Pensieve.app`).
- **In-app auto-updates:** Once installed, Pensieve checks `releases/latest/download/latest.json` automatically on launch (and on demand inside **Desktop Settings → App Updates**), verifies the Minisign signature, downloads the update, and relaunches cleanly.
- **Publishing a new release:** Bump `"version"` consistently in `package.json`, `src-tauri/tauri.conf.json`, and `src-tauri/Cargo.toml`, commit to `main`, and push a `vX.Y.Z` tag (or trigger **Release macOS Desktop** via GitHub Actions `workflow_dispatch`).
