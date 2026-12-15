"""Clip Office - local web server (127.0.0.1 only) serving the 3D office and its API."""
from __future__ import annotations

import json
import mimetypes
import os
import re
import secrets
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import office_chat as chat
import office_core as core
import office_research as research

WEB = Path(__file__).resolve().parent / "web"
PORT = 8765
TOKEN = secrets.token_urlsafe(24)       # injected into the page; required on every API call
TOKEN_FILE = core.DATA_DIR / ".token"   # lets the launcher ask an old copy to stop after an update


def code_build() -> str:
    """Fingerprint of the code on disk (Clip Office + HighlightClipper engine). If it changes
    while the server runs, a git pull happened and the running server is out of date."""
    files = sorted(Path(__file__).resolve().parent.glob("*.py")) + [core.CLIPPER_DIR / "engine.py"]
    parts = []
    for f in files:
        try:
            parts.append(f"{f.name}:{f.stat().st_mtime_ns}")
        except OSError:
            pass
    return str(abs(hash("|".join(parts))))


BUILD = code_build()

store: core.Store | None = None
office: core.Office | None = None


def start_backend():
    try:
        core.DATA_DIR.mkdir(exist_ok=True)
        TOKEN_FILE.write_text(TOKEN, "utf-8")
    except OSError:
        pass
    global store, office
    store = core.Store()
    for o in store.data["offices"]:
        research.fill_defaults(o)
    office = core.Office(store)
    research.scheduler(store)


# --------------------------------------------------------------------------- API actions
def api_state(_body):
    snap = store.snapshot()
    snap["suggested"] = {o["id"]: core.suggested_slot(o) for o in store.data["offices"]}
    snap["part_slots"] = {}
    for o in store.data["offices"]:
        if not research.is_research(o):
            snap["part_slots"].update(core.part_slots(store, o))
    snap["framings"] = list(core.engine.SHORT_FRAMING)
    snap["videos_root"] = str(core.VIDEOS_ROOT)
    snap["stale"] = code_build() != BUILD
    snap["chat"] = chat.status()
    snap["research_tips"] = research.tips_for_all(store)
    snap["trash"] = {o["id"]: core.trash_info(store, o) for o in store.data["offices"] if not research.is_research(o)}
    snap["countries"] = research.COUNTRIES
    snap["research_defaults"] = research.DEFAULT_TOPICS
    snap["app"] = dict(store.data.get("app", {}), cpus=os.cpu_count() or 4)
    snap["logins"] = {o["id"]: core.login_status(o) for o in store.data["offices"]}
    return snap


def _office(body) -> dict:
    o = store.office(str(body.get("office", "")))
    if not o:
        raise ValueError("That office no longer exists.")
    return o


def _job(body) -> dict:
    j = store.job(str(body.get("id", "")))
    if not j:
        raise ValueError("That job no longer exists.")
    return j


def api_office_save(body):
    name = str(body.get("name", "")).strip()[:40]
    if not name:
        raise ValueError("Give the office a name.")
    existing = store.office(str(body.get("id", "")))
    kind = existing["kind"] if existing else ("research" if body.get("kind") == "research" else "clip")
    if kind == "research":
        return save_research_office(existing, name, body)
    tt, yt = core.clean_handle(body.get("tiktok", "")), core.clean_handle(body.get("youtube", ""))
    if not tt and not yt:
        raise ValueError("Add at least a TikTok or a YouTube Shorts @handle.")
    with store.lock:
        o = store.office(str(body.get("id", "")))
        if o is None:
            oid = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:20] or "office"
            while store.office(oid):
                oid += "x"
            o = {"id": oid, "color": core.COLORS[len(store.data["offices"]) % len(core.COLORS)]}
            core.fill_office_defaults(o)
            research.fill_defaults(o)
            store.data["offices"].append(o)
        o.update(name=name, tiktok=tt, youtube=yt,
                 niche=str(body.get("niche", "")).strip()[:100],
                 hashtags=" ".join(re.findall(r"#\w+", str(body.get("hashtags", ""))))[:200],
                 notes=str(body.get("notes", "")).strip()[:600])
        if re.fullmatch(r"#[0-9a-fA-F]{6}", str(body.get("color", ""))):
            o["color"] = body["color"]
        srcs = body.get("sources", [])
        if isinstance(srcs, str):
            srcs = re.split(r"[\n,]+", srcs)
        o["sources"] = [s.strip() for s in srcs if s.strip()][:20]
        s = o["settings"]
        for k, lo, hi in (("videos_per_scout", 1, 10), ("clips_per_video", 1, 10),
                          ("min_len", 5, 600), ("max_len", 10, 600), ("auto_scout_hours", 0, 168)):
            if k in body.get("settings", {}):
                s[k] = max(lo, min(hi, float(body["settings"][k]) if k == "auto_scout_hours"
                                   else int(body["settings"][k])))
        if s["max_len"] < s["min_len"]:
            s["max_len"] = s["min_len"]
        if "part_gap" in body.get("settings", {}):
            g = int(body["settings"]["part_gap"])
            s["part_gap"] = g if g in core.PART_GAPS else 3
        if "trash_days" in body.get("settings", {}):
            d = int(body["settings"]["trash_days"])
            s["trash_days"] = d if d in core.TRASH_DAYS else 3
        for k in ("cta", "cta_last"):
            if k in body.get("settings", {}):
                s[k] = " ".join(str(body["settings"][k]).split())[:80]
        for k in ("captions", "headline", "watermark", "auto_trash", "cover"):
            if k in body.get("settings", {}):
                s[k] = bool(body["settings"][k])
        if body.get("settings", {}).get("mode") in ("highlights", "parts"):
            s["mode"] = body["settings"]["mode"]
        if "part_len" in body.get("settings", {}):
            s["part_len"] = max(30, min(3600, int(body["settings"]["part_len"])))
        if body.get("settings", {}).get("scout_pick") in ("latest", "top"):
            s["scout_pick"] = body["settings"]["scout_pick"]
        if body.get("settings", {}).get("framing") in core.engine.SHORT_FRAMING:
            s["framing"] = body["settings"]["framing"]
        store.touch()
    return {"id": o["id"]}


def _new_office_id(name: str) -> str:
    oid = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:20] or "office"
    while store.office(oid):
        oid += "x"
    return oid


def save_research_office(o, name: str, body: dict):
    r = body.get("research") or {}
    first = o is None
    with store.lock:
        if first:
            o = {"id": _new_office_id(name), "kind": "research",
                 "color": core.COLORS[len(store.data["offices"]) % len(core.COLORS)]}
            core.fill_office_defaults(o)
            research.fill_defaults(o)
            store.data["offices"].append(o)
        o.update(name=name, notes=str(body.get("notes", "")).strip()[:600])
        if re.fullmatch(r"#[0-9a-fA-F]{6}", str(body.get("color", ""))):
            o["color"] = body["color"]
        rs = o["research"]
        if r.get("country") in research.COUNTRIES:
            rs["country"] = r["country"]
        if "run_hour" in r:
            rs["run_hour"] = max(0, min(23, int(r["run_hour"])))
        if "auto" in r:
            rs["auto"] = bool(r["auto"])
        if "per_topic" in r:
            rs["per_topic"] = max(5, min(40, int(r["per_topic"])))
        if "topics" in r:
            t = r["topics"]
            t = re.split(r"[\n,]+", t) if isinstance(t, str) else t
            rs["topics"] = list(dict.fromkeys(x.strip()[:60] for x in t if str(x).strip()))[:40] or list(research.DEFAULT_TOPICS)
        store.touch()
    if first:                      # a new Research office gets to work straight away
        o["rstate"]["last_day"] = time.strftime("%Y-%m-%d")
        research.start_run(store, o)
    return {"id": o["id"]}


def api_trash_empty(body):
    o = _office(body)
    freed = core.purge_trash(store, o, everything=True)
    return {"freed": core._fmt_bytes(freed)}


def api_trash_restore(body):
    core.restore_from_trash(store, _job(body))
    return {}


def api_trash_now(body):
    j = _job(body)
    o = store.office(j["office"])
    if not core.move_to_trash(store, o, j, "you binned it"):
        raise ValueError("There's no video file to bin.")
    return {}


def api_research_run(body):
    o = _office(body)
    if not research.is_research(o):
        raise ValueError("That isn't a Research office.")
    research.start_run(store, o, str(body.get("focus", "")))
    return {}


def api_research_report(body):
    o = _office(body)
    return {"report": research.report(o["id"])}


def api_add_source(body):
    o = _office(body)
    src = str(body.get("source", "")).strip()[:200]
    if not src:
        raise ValueError("No source given.")
    core.parse_source(src)           # same check as the Scout box
    with store.lock:
        if src.lower() not in (s.lower() for s in o["sources"]):
            o["sources"] = (o["sources"] + [src])[:20]
        store.touch()
    return {"sources": o["sources"]}


def api_office_delete(body):
    o = _office(body)
    with store.lock:
        store.data["offices"].remove(o)
        store.data["jobs"] = [j for j in store.data["jobs"] if j["office"] != o["id"]]
        store.touch()
    return {}


def api_scout(body):
    o = _office(body)
    srcs = body.get("sources") or [body.get("source", "")]
    made = []
    for src in srcs:
        src = str(src).strip()[:300]
        core.parse_source(src)                 # validates; raises a friendly error
        made.append(store.add_job(kind="scout", office=o["id"], stage="scout", source=src)["id"])
    return {"jobs": made}


def api_job(body):
    j = _job(body)
    act = body.get("action")
    with store.lock:
        if act == "retry":
            if j["status"] != "error":
                raise ValueError("Only failed jobs can be retried.")
            j["status"], j["error"], j["progress"] = "queued", "", 0
        elif act == "delete":
            store.data["jobs"].remove(j)
        elif act == "update":
            for k in ("caption_tt", "yt_title", "caption_yt", "headline"):
                if k in body:
                    j[k] = str(body[k])[:2200]
            if "headline" in body and j.get("stage") in ("caption", "upload") and j.get("kind") == "clip":
                pass   # headline is burned in; changing it needs a re-render (use "rerender")
        elif act in ("split", "highlights"):
            # send one source video to the other agent: whole video in parts, or best moments
            if j.get("kind") != "source" or j["status"] in ("queued", "working"):
                raise ValueError("Only a finished or failed source video can be sent on.")
            j.update(stage=act, status="queued", progress=0, error="")
        elif act == "rerender":
            if j.get("kind") != "clip":
                raise ValueError("Only clips can be re-rendered.")
            j.update(stage="edit", status="queued", progress=0, error="")
            j.pop("platforms", None)
        else:
            raise ValueError("Unknown action.")
        store.touch()
    return {}


def api_upload(body):
    j, o = _job(body), None
    o = store.office(j["office"])
    with store.lock:
        core.handoff(store, o, j, str(body.get("platform")), str(body.get("mode")), str(body.get("when", "")))
    return {}


def api_posted(body):
    j = _job(body)
    with store.lock:
        core.mark_posted(store, j, str(body.get("platform")), str(body.get("link", ""))[:300])
    return {}


def api_boss(body):
    o = _office(body)
    rt = store.runtime.get(o["id"], {}).get("boss", {})
    if not rt.get("busy"):
        threading.Thread(target=core.boss_refresh, args=(store, o), daemon=True).start()
    return {}


def api_reveal(body):
    j = _job(body)
    if not j.get("file"):
        raise ValueError("No video file yet.")
    core.reveal_file(j["file"])
    return {}


def api_cover(body):
    j = _job(body)
    core.make_cover(store, j, body.get("text"))
    return {}


def api_reveal_cover(body):
    j = _job(body)
    if not j.get("cover") or not os.path.isfile(j["cover"]):
        raise ValueError("No cover for this video yet.")
    core.reveal_file(j["cover"])
    return {}


def api_studio(body):
    j = _job(body)
    core.open_studio(store.office(j["office"]), str(body.get("platform", "tt")))
    return {}


def api_login(body):
    core.open_login(_office(body), str(body.get("platform", "tt")))
    return {}


def api_app_save(body):
    """Settings for this PC, shared by every office."""
    with store.lock:
        a = store.data.setdefault("app", {})
        if "parallel" in body:
            a["parallel"] = max(1, min(8, int(body["parallel"])))
        if "gpu" in body:
            a["gpu"] = bool(body["gpu"])
        core.apply_app_settings(store)
        store.touch()
    return {"app": a, "encoder": core.encoder_name()}


def api_encoder(_body):
    return {"encoder": core.encoder_name()}


def api_chat(body):
    o = _office(body)
    hist = body.get("history") if isinstance(body.get("history"), list) else []
    return chat.answer(store, o, str(body.get("question", "")), hist)


def api_chat_key(body):
    chat.save_key(str(body.get("key", "")))
    return chat.status()


def api_shutdown(_body):
    """Save and exit, so the launcher can start the updated code. Unfinished jobs resume."""
    def bye():
        try:
            store.save_now()
        finally:
            os._exit(0)
    threading.Timer(0.3, bye).start()
    return {}


def api_open_folder(body):
    o = _office(body)
    p = core.VIDEOS_ROOT / core.engine._safe(o["name"])
    p.mkdir(parents=True, exist_ok=True)
    os.startfile(str(p))  # type: ignore[attr-defined]
    return {}


ROUTES = {"/api/state": api_state, "/api/office/save": api_office_save,
          "/api/office/delete": api_office_delete, "/api/scout": api_scout, "/api/job": api_job,
          "/api/upload": api_upload, "/api/posted": api_posted, "/api/boss/refresh": api_boss,
          "/api/reveal": api_reveal, "/api/cover": api_cover, "/api/cover/reveal": api_reveal_cover, "/api/studio": api_studio, "/api/folder": api_open_folder,
          "/api/login": api_login, "/api/shutdown": api_shutdown,
          "/api/chat": api_chat, "/api/chat/key": api_chat_key,
          "/api/research/run": api_research_run, "/api/research/report": api_research_report,
          "/api/office/add_source": api_add_source,
          "/api/trash/empty": api_trash_empty, "/api/trash/restore": api_trash_restore, "/api/trash/now": api_trash_now,
          "/api/app/save": api_app_save, "/api/encoder": api_encoder}


# --------------------------------------------------------------------------- HTTP
class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def _host_ok(self) -> bool:
        # blocks DNS-rebinding: only answer requests addressed to this machine
        host = (self.headers.get("Host") or "").split(":")[0]
        return host in ("127.0.0.1", "localhost")

    def _send(self, code: int, body: bytes, ctype: str, extra: dict | None = None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, code: int, obj):
        self._send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json")

    def do_GET(self):
        if not self._host_ok():
            return self._send(403, b"forbidden", "text/plain")
        u = urlparse(self.path)
        if u.path == "/api/ping":
            return self._json(200, {"app": "clip-office", "stale": code_build() != BUILD})
        if u.path in ("/", "/index.html"):
            html = (WEB / "index.html").read_text("utf-8").replace("{{TOKEN}}", TOKEN)
            return self._send(200, html.encode("utf-8"), "text/html; charset=utf-8")
        if u.path.startswith("/static/"):
            p = (WEB / u.path[len("/static/"):]).resolve()
            if WEB.resolve() not in p.parents or not p.is_file():
                return self._send(404, b"not found", "text/plain")
            ctype = mimetypes.guess_type(p.name)[0] or "application/octet-stream"
            if p.suffix == ".js":
                ctype = "text/javascript"
            return self._send(200, p.read_bytes(), ctype + ("; charset=utf-8" if ctype.startswith("text") else ""))
        if u.path.startswith("/cover/"):
            if parse_qs(u.query).get("t", [""])[0] != TOKEN:
                return self._send(403, b"forbidden", "text/plain")
            j = store.job(u.path[len("/cover/"):])
            if not j or not j.get("cover") or not os.path.isfile(j["cover"]):
                return self._send(404, b"not found", "text/plain")
            return self._file_range(j["cover"])
        if u.path.startswith("/media/"):
            if parse_qs(u.query).get("t", [""])[0] != TOKEN:
                return self._send(403, b"forbidden", "text/plain")
            j = store.job(u.path[len("/media/"):])
            if not j or not j.get("file") or not os.path.isfile(j["file"]):
                return self._send(404, b"not found", "text/plain")
            return self._file_range(j["file"])
        self._send(404, b"not found", "text/plain")

    do_HEAD = do_GET

    def _file_range(self, path: str):
        size = os.path.getsize(path)
        start, end = 0, size - 1
        m = re.match(r"bytes=(\d*)-(\d*)", self.headers.get("Range") or "")
        if m and (m.group(1) or m.group(2)):
            if m.group(1):
                start = int(m.group(1))
                end = int(m.group(2)) if m.group(2) else size - 1
            else:
                start = max(0, size - int(m.group(2)))
            end = min(end, size - 1)
            code = 206
        else:
            code = 200
        length = end - start + 1
        self.send_response(code)
        self.send_header("Content-Type", "image/jpeg" if path.lower().endswith(".jpg") else "video/mp4")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if code == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if self.command == "HEAD":
            return
        with open(path, "rb") as f:
            f.seek(start)
            left = length
            try:
                while left > 0:
                    chunk = f.read(min(262144, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
            except (ConnectionError, OSError):
                pass

    def do_POST(self):
        if not self._host_ok() or self.headers.get("X-Office-Token") != TOKEN:
            return self._json(403, {"error": "Not allowed."})
        fn = ROUTES.get(urlparse(self.path).path)
        if not fn:
            return self._json(404, {"error": "Unknown endpoint."})
        try:
            n = min(int(self.headers.get("Content-Length") or 0), 1_000_000)
            body = json.loads(self.rfile.read(n) or b"{}")
            if not isinstance(body, dict):
                raise ValueError("Bad request.")
            self._json(200, fn(body) or {})
        except ValueError as err:
            self._json(400, {"error": str(err)})
        except Exception as err:   # noqa: BLE001
            self._json(500, {"error": f"{err.__class__.__name__}: {err}"})


def make_server(port: int = PORT) -> ThreadingHTTPServer:
    srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    srv.daemon_threads = True
    return srv


if __name__ == "__main__":
    start_backend()
    s = make_server()
    print(f"Clip Office running at http://127.0.0.1:{PORT}/")
    s.serve_forever()
