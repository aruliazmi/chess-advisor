# Chess Advisor

Stockfish move suggestions with win percentages drawn straight on the chess.com board. A Chrome
extension (Manifest V3) and a Tampermonkey userscript share the same overlay logic; the engine runs
on a small HTTP API (Stockfish 19, MultiPV 4, WDL). Read-only: it never moves a piece.

![Overlay on the board](docs/overlay.jpg)

## Features

- **Top 3 arrows** with win percentage pills — green best, blue second, amber third. Knight moves are
  drawn as an L path, everything else as a straight ray.
- **Panel (`Notes`)** with 4 candidates, evaluation, a ★ on the recommended pick, a suggested think
  time (`wait ~4s`) and a risk line (`match 29% · avg #2.4 · streak 0`). Draggable by the header,
  position remembered; `Alt + A` pauses/resumes.
- **Picker** — accuracy-aware: the popup's **Rating target** (300–2500) maps to an expected chess.com
  accuracy, and the ★ pick is sampled from the top 10 candidates (weights by distance to that accuracy).
  The panel's risk line shows the running estimate: `acc 72% (aim 63%) · match 29% · streak 0`.
- **Window mode** — the script keeps reading the board but stops touching the page DOM; the advisor
  renders in its own small Chrome window.
- Works on live games (`.clock-component` clocks) and bot games (`/play/computer`).

## Install — Chrome extension (recommended)

Not on the Chrome Web Store; load it unpacked.

### From the release ZIP

1. Download `chess-advisor-extension.zip` from the [latest release](../../releases/latest) and extract it.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, pick the
   extracted folder (the one with `manifest.json`).
3. Pin the **Chess Advisor** icon. The popup shows engine status and the settings.
4. Open a chess.com game — arrows and percentages appear on your turn.

### From source

```bash
git clone https://github.com/aruliazmi/chess-advisor.git
cd chess-advisor
python3 build_content.py        # regenerates extension/content.js from userscript.user.js
cd extension && zip -r ../extension.zip . && cd ..
```

Then load the `extension/` folder with **Load unpacked**.

## Install — Userscript (Tampermonkey)

1. Install [Tampermonkey](https://www.tampermonkey.net/) in Chrome, Edge or Firefox.
2. Open
   [`userscript.user.js`](https://raw.githubusercontent.com/aruliazmi/chess-advisor/main/userscript.user.js)
   and confirm **Install**.
3. Open a chess.com game — same overlay as the extension.

Keep **one** install active: if both the extension and the userscript are present, the second copy
sees the first and exits.

## Usage

| Element | Meaning |
|---|---|
| Green arrow | best move (highest win %) |
| Blue arrow | second move |
| Amber arrow | third move |
| ★ in the list | the pick recommended for you to play |
| `wait ~4s` | suggested thinking time for that position |
| `match %` | share of picks that were the engine's #1 (risk meter turns red above 70 % or on a 3-pick streak) |

- `Alt + A` — pause / resume the overlay.
- Drag the panel by its header — the position is saved in `localStorage`.
- Extension popup: overlay switch, **Mode** (`On-page overlay` / `Separate window`), **Rating target**,
  **Open advisor window**, engine health.

![Separate window mode](docs/window.jpg)

## Engine API (self-host)

The public deployment is `https://fck.ai.id/chess-advisor/`, but the API is small enough to host
anywhere. Requirements: Python 3.10+, `aiohttp`, and a Stockfish binary with NNUE (Stockfish 19
recommended).

```bash
python3 -m pip install aiohttp

curl -L -o sf19.tgz \
  https://github.com/official-stockfish/Stockfish/releases/download/sf_19/stockfish-linux-x86-64-universal.tar.gz
tar xzf sf19.tgz
install -m751 stockfish/stockfish-linux-x86-64-universal /usr/local/bin/stockfish19
```

`server.py` constants at the top:

| Constant | Default | Note |
|---|---|---|
| `STOCKFISH` | `/usr/local/bin/stockfish19` | engine binary path |
| `THREADS` | `8` | engine threads |
| `HASH_MB` | `512` | engine hash, MB |
| port | `8799` | `web.run_app(..., host="127.0.0.1", port=8799)` |

Deploy with the included unit and reverse proxy:

```bash
sudo cp deploy/chess-advisor.service /etc/systemd/system/
sudo systemctl enable --now chess-advisor
# nginx: deploy/nginx-fck.ai.id.conf maps /chess-advisor/ -> 127.0.0.1:8799
```

The server reads `userscript.user.js`, `index.html` and `extension.zip` from its own directory.

### Point the client at your domain

Replace `fck.ai.id` in these places, then rebuild `extension/content.js`:

| File | What to change |
|---|---|
| `userscript.user.js` | `@namespace`, `@connect`, `const API` |
| `extension/manifest.json` | `host_permissions` |
| `extension/background.js` | `API`, `HEALTH` |
| `extension/popup.html` | footer URL |
| `index.html`, `README.md` | links |

```bash
python3 build_content.py      # userscript.user.js -> extension/content.js
```

## API

```http
POST /chess-advisor/api/eval
Content-Type: application/json

{"fen": "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", "multipv": 4, "movetime": 1200}
```

```json
{
  "ok": true, "depth": 17, "ms": 1204, "fen": "…",
  "moves": [
    {"uci": "e2e4", "san": null, "win": 52.1, "cp": 26, "mate": null, "depth": 17, "pv": ["e2e4", "…"]}
  ]
}
```

- `win` — win expectancy for the side to move, `(W + D/2) / 10` from the WDL permille.
- `GET /chess-advisor/api/health` → `{"ok": true, "engine": "/usr/local/bin/stockfish19"}`.

## Project layout

```
chess-advisor/
├── server.py               # aiohttp engine API (:8799) + static files
├── userscript.user.js      # overlay + picker logic (source of truth)
├── build_content.py        # generates extension/content.js from userscript.user.js
├── index.html              # landing page
├── extension/              # MV3 extension
│   ├── manifest.json
│   ├── content.js          # generated
│   ├── background.js       # engine requests, state broadcast, advisor window
│   ├── advisor.html/js     # zero-footprint window UI
│   ├── popup.html/js       # toolbar popup
│   ├── chess.min.js        # chess.js 0.12.1 (bundled; MV3 forbids remote code)
│   └── icons/
├── deploy/
│   ├── chess-advisor.service
│   └── nginx-fck.ai.id.conf
└── docs/
```

## How it works (short)

- Board: `#board-single` (live) or `wc-chess-board` (bot); pieces are `.piece` nodes carrying
  `square-<file><rank>` classes. Colour from `.clock-component.clock-bottom`; side to move from
  `.main-line-ply` count parity (then the clock class).
- Position tracking: chess.js with a placement compare, shortest-path DFS catch-up (≤3 ply, 60 ms
  budget) and a `resetFromDom` fallback; 3 s cooldown after a failed restore.
- Engine service: one warm Stockfish 19 process (`_engine` + `asyncio.Lock`) warmed at startup;
  `MultiPV` and `isready` per request. Spawning a fresh SF19 costs 4–5 s, so never per request.
- Overlay: SVG viewBox 0 0 800 800 inside the board, one path + a percentage pill per move.
- Window mode: `teardownOverlay()` removes panel, arrows and style; state is pushed through
  `chrome.runtime.sendMessage({type:'ca_state'})` every 800 ms (only on change, 4 s heartbeat) and
  `advisor.html` renders it in a 410×720 popup window.

## Limits

- Live and bot games only; `/analysis/` pages (no clocks) stay quiet.
- After a mid-game reload the position is rebuilt from the board and the move-list parity.
- The extension must be loaded unpacked (Developer mode) since it is not published on the Web Store.

## License

MIT — see [LICENSE](LICENSE).
