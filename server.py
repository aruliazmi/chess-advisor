# Chess Advisor backend: Stockfish MultiPV + WDL -> JSON for the chess.com overlay userscript
# aiohttp, python 3.10+, stockfish at /usr/games/stockfish
import asyncio
import json
import os
import time

from aiohttp import web

STOCKFISH = "/usr/local/bin/stockfish19"
ROOT = os.path.dirname(os.path.abspath(__file__))
MAX_CONCURRENT = 3
THREADS = 8
HASH_MB = 512
tasks_sem = asyncio.Semaphore(MAX_CONCURRENT)


def parse_info_line(line):
    toks = line.split()
    if "multipv" not in toks or "pv" not in toks:
        return None
    try:
        mpv = int(toks[toks.index("multipv") + 1])
    except (ValueError, IndexError):
        return None
    out = {"multipv": mpv, "depth": 0, "cp": None, "mate": None, "wdl": None, "pv": []}
    if "depth" in toks:
        try:
            out["depth"] = int(toks[toks.index("depth") + 1])
        except (ValueError, IndexError):
            pass
    if "score" in toks:
        i = toks.index("score")
        kind = toks[i + 1] if i + 1 < len(toks) else ""
        try:
            val = int(toks[i + 2])
        except (ValueError, IndexError):
            val = 0
        if kind == "cp":
            out["cp"] = val
        elif kind == "mate":
            out["mate"] = val
    if "wdl" in toks:
        i = toks.index("wdl")
        try:
            out["wdl"] = [int(toks[i + 1]), int(toks[i + 2]), int(toks[i + 3])]
        except (ValueError, IndexError):
            pass
    pv_i = toks.index("pv")
    out["pv"] = toks[pv_i + 1:]
    return out


_engine = None
_engine_lock = asyncio.Lock()


async def _send(proc, cmd):
    proc.stdin.write((cmd + "\n").encode())
    await proc.stdin.drain()


async def _drain_until(proc, marker):
    while True:
        raw = await proc.stdout.readline()
        if not raw:
            return False
        if raw.decode(errors="replace").strip() == marker:
            return True


async def _start_engine():
    global _engine
    proc = await asyncio.create_subprocess_exec(
        STOCKFISH,
        stdin=asyncio.subprocess.PIPE,
        stdout=asyncio.subprocess.PIPE,
    )
    for cmd in ("uci", "setoption name UCI_ShowWDL value true",
                "setoption name Threads value %d" % THREADS,
                "setoption name Hash value %d" % HASH_MB, "isready"):
        await _send(proc, cmd)
    await _drain_until(proc, "readyok")
    _engine = proc
    return proc


async def _get_engine():
    if _engine is None or _engine.returncode is not None:
        return await _start_engine()
    return _engine


async def stockfish_eval(fen, multipv=3, movetime=1200):
    """keep one warm Stockfish process (SF19 net load + big hash costs seconds per spawn otherwise)."""
    async with _engine_lock:
        proc = await _get_engine()
        await _send(proc, "setoption name MultiPV value %d" % multipv)
        await _send(proc, "isready")
        await _drain_until(proc, "readyok")
        await _send(proc, "position fen " + fen)
        await _send(proc, "go movetime %d" % movetime)

        entries = {}
        depth = 0
        while True:
            raw = await proc.stdout.readline()
            if not raw:
                break
            line = raw.decode(errors="replace").strip()
            if line.startswith("info"):
                e = parse_info_line(line)
                if e:
                    entries[e["multipv"]] = e
                    depth = max(depth, e["depth"])
            elif line.startswith("bestmove"):
                break

        turn_white = fen.split()[1] == "w"
        moves = []
        for mpv in sorted(entries):
            e = entries[mpv]
            uci = e["pv"][0] if e["pv"] else None
            if not uci:
                continue
            if e["wdl"]:
                w, d, l = e["wdl"]
                win = (w + d / 2) / 10.0 if turn_white else (l + d / 2) / 10.0
            elif e["mate"] is not None:
                m = e["mate"]
                if turn_white:
                    win = 100.0 if m > 0 else 0.0
                else:
                    win = 0.0 if m > 0 else 100.0
            elif e["cp"] is not None:
                cp = e["cp"] if turn_white else -e["cp"]
                win = 50 + 50 * (2 / (1 + pow(2.718281828, -0.00368208 * cp)) - 1)
            else:
                win = 50.0
            moves.append({
                "uci": uci,
                "san": None,
                "win": round(win, 1),
                "cp": e["cp"],
                "mate": e["mate"],
                "depth": e["depth"],
                "pv": e["pv"][:8],
            })
        return {"depth": depth, "moves": moves}


async def handle_eval(request):
    try:
        body = await request.json()
    except Exception:
        return web.json_response({"ok": False, "error": "bad json"}, status=400)
    fen = (body.get("fen") or "").strip()
    parts = fen.split()
    if len(parts) != 6:
        return web.json_response({"ok": False, "error": "fen needs 6 fields"}, status=400)
    try:
        multipv = max(1, min(12, int(body.get("multipv", 3))))
        movetime = max(200, min(3000, int(body.get("movetime", 1200))))
    except Exception:
        multipv, movetime = 3, 1200
    t0 = time.time()
    async with tasks_sem:
        try:
            res = await asyncio.wait_for(stockfish_eval(fen, multipv, movetime), timeout=12)
        except Exception as e:
            global _engine
            try:
                _engine.kill()
            except Exception:
                pass
            _engine = None
            return web.json_response({"ok": False, "error": str(e)}, status=500)
    res["ok"] = True
    res["ms"] = int((time.time() - t0) * 1000)
    res["fen"] = fen
    return web.json_response(res, headers={"Access-Control-Allow-Origin": "*", "Cache-Control": "no-store"})


async def handle_extension_zip(request):
    path = os.path.join(ROOT, "extension.zip")
    return web.FileResponse(path, headers={
        "Content-Disposition": 'attachment; filename="chess-advisor-extension.zip"',
        "Cache-Control": "no-cache",
    })


async def handle_userscript(request):
    path = os.path.join(ROOT, "userscript.user.js")
    with open(path) as f:
        js = f.read()
    return web.Response(text=js, content_type="text/javascript", headers={
        "Cache-Control": "no-cache",
        "Access-Control-Allow-Origin": "*",
    })


async def handle_index(request):
    path = os.path.join(ROOT, "index.html")
    with open(path) as f:
        html = f.read()
    return web.Response(text=html, content_type="text/html", headers={"Cache-Control": "no-cache"})


async def handle_health(request):
    return web.json_response({"ok": True, "engine": STOCKFISH, "time": time.time()})


async def handle_options(request):
    return web.Response(headers={
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
    })


async def on_startup(app):
    try:
        await _get_engine()
    except Exception:
        pass


app = web.Application()
app.on_startup.append(on_startup)
app.router.add_get("/", handle_index)
app.router.add_get("/extension.zip", handle_extension_zip)
app.router.add_get("/userscript.user.js", handle_userscript)
app.router.add_get("/api/health", handle_health)
app.router.add_post("/api/eval", handle_eval)
app.router.add_route("OPTIONS", "/api/eval", handle_options)

if __name__ == "__main__":
    web.run_app(app, host="127.0.0.1", port=8799, print=None)
