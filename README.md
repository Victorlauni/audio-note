# EarLab — Guitar Practice Studio

A client-side web app built for guitarists learning songs by ear. Load local audio or video files, slow down tricky passages without changing pitch, loop phrases on an interactive waveform, and save timestamped notes directly in your browser.

## Features

- **Audio & Video Loading**: Drag-and-drop or pick `.mp3`, `.mp4`, `.flac`, `.wav` (plus browser-supported audio/video formats). `.mp4` files include a collapsible **Show / Hide Video** preview pane synced to playback speed.
- **Interactive Waveform & Single A–B Loop**: Zoom (`1x`–`8x`), pan, click to scrub, drag **A** / **B** loop handles, and view clickable timestamp label pins along the ruler.
- **Pitch-Locked Speed Control**: Presets (`0.5x`–`1.25x`) and fine slider (`0.25x`–`1.50x`) with `preservesPitch` enabled.
- **Global Song Memo & Timestamp Labels**: Track `Key`, `Mode / Scale`, `Tuning`, `Capo`, `BPM`, freeform practice notes, and plain chronological timestamp labels (click timestamp to seek, click text to edit inline).
- **Local Autosave & Cleanup**: Automatically persists projects and media files in browser **IndexedDB**, with **Export / Import `.earlab.json`**, **Reset** (clears notes/loop while keeping the song file), **Remove** (deletes project + cached media), and **Clear All Local Data**.

## Keyboard Shortcuts

| Key | Action |
| --- | --- |
| `Space` | Play / Pause |
| `[` / `]` | Set Loop A / Loop B |
| `L` | Toggle A–B Loop |
| `←` / `→` | Nudge ±2 seconds |
| `-` / `+` | Decrease / Increase speed (`0.05x`) |
| `M` | Add timestamp label at current time |
| `?` | Open shortcuts help |
| `Esc` | Close modals / drawer |

## Development

```bash
npm install
npm run dev
```

### Test & Build

```bash
npm test
npm run build
```

## Deploying to GitHub Pages

1. Push this repository to GitHub with `main` as your default branch.
2. In your repository settings, go to **Settings → Pages** and set **Source** to **GitHub Actions**.
3. The included [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) workflow automatically builds and deploys `./dist` on every push to `main`.
