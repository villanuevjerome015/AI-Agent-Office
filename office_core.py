"""Clip Office - the agents, their shared state, and the work loop.

One office per TikTok / YouTube Shorts account. Each office has six desks:

  Scout        finds source videos from a @youtuber, a channel/video link or search words
  Highlighter  finds the best moments (replay graph, comment timestamps, audio spikes)
  Editor       renders 9:16 shorts with captions, headline and watermark
  Captioner    writes the post caption, YouTube title and hashtags
  Uploader     asks you: post now / schedule / skip, then hands off to TikTok/YouTube Studio
  Boss         reads your public post stats and tells the team what works

No AI service is used: every decision is rule-based, and the Boss's numbers
feed back into the Captioner (hashtags, hook style) and Uploader (best time).
"""
from __future__ import annotations

import hashlib
import inspect
import json
import os
import re
import shutil
import statistics
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import uuid
from datetime import datetime, timedelta
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent
DATA_DIR = APP_DIR / "data"
STATE_FILE = DATA_DIR / "state.json"
CLIPPER_DIR = Path.home() / "Documents" / "HighlightClipper"
VIDEOS_ROOT = Path.home() / "Videos" / "ClipOffice"
TRASH_ROOT = VIDEOS_ROOT / "Trash"
TRASH_DAYS = (0, 1, 3, 7, 14, 30)
JARVIS_DIR = Path(os.getenv("LOCALAPPDATA", str(Path.home()))) / "Jarvis Agent Office"

sys.path.insert(0, str(CLIPPER_DIR))
import engine  # noqa: E402  (HighlightClipper's engine: detection, download, 9:16 render)

AGENTS = ["scout", "highlighter", "splitter", "editor", "captioner", "uploader", "boss"]
STAGE_AGENT = {"scout": "scout", "highlights": "highlighter", "split": "splitter", "edit": "editor",
               "caption": "captioner", "upload": "uploader", "live": "boss"}
COLORS = ["#5cc8a8", "#f28b70", "#7c9cf5", "#f2c14e", "#b48cf2", "#4fb3d9"]

DEFAULT_SETTINGS = {
    "videos_per_scout": 2,      # source videos Scout sends on per request
    "clips_per_video": 3,       # highlights kept per source video
    "min_len": 15,
    "max_len": 60,
    "framing": "Blurred background",
    "captions": True,           # burned-in word-by-word subtitles
    "headline": True,           # big title above the video
    "watermark": True,          # @handle under the captions
    "auto_scout_hours": 0,      # 0 = off; otherwise scout every saved source this often
    "scout_pick": "latest",     # "latest": newest uploads first; "top": uploads beating the channel's usual views
    "mode": "highlights",       # "highlights": Highlighter clips the best moments; "parts": Splitter posts the whole video in parts
    "part_len": 600,            # longest part in seconds (TikTok: 10 min in the app, 60 min from TikTok Studio on the web)
    "auto_trash": True,         # once a video is posted everywhere it was meant to go, move its file to the trash can
    "trash_days": 3,            # the trash can empties itself after this many days (0 = delete right away)
    "cta": "",                  # end text shown over the last 3 s of every video, e.g. "Follow for the next part!"
    "cta_last": "Follow for more!",   # used instead on the final part of a series (no next part to follow for)
    "cover": True,              # make a cover image (big title + "Part 2 of 3") for every video
    "part_gap": 3,              # hours between parts of the same video when scheduling (Part 2 = Part 1 + gap)
}
PART_GAPS = (1, 2, 3, 4, 6, 12, 24)
PART_LENGTHS = (60, 90, 180, 300, 600, 1200, 3600)

class Limiter:
    """Like a semaphore, but its size can change while the app runs (Settings → This PC)."""

    def __init__(self, limit: int):
        self.limit, self.active = limit, 0
        self.cond = threading.Condition()

    def set_limit(self, limit: int):
        with self.cond:
            self.limit = max(1, int(limit))
            self.cond.notify_all()

    def __enter__(self):
        with self.cond:
            while self.active >= self.limit:
                self.cond.wait()
            self.active += 1

    def __exit__(self, *exc):
        with self.cond:
            self.active -= 1
            self.cond.notify_all()


HEAVY = Limiter(2)   # downloads/renders at once across all offices (Settings → This PC)
APP_DEFAULTS = {"parallel": 2,     # videos analysed/rendered at the same time
                "gpu": True}       # encode on the graphics card when it works


def apply_app_settings(store: "Store"):
    a = store.data.setdefault("app", {})
    for k, v in APP_DEFAULTS.items():
        a.setdefault(k, v)
    HEAVY.set_limit(a["parallel"])
    engine.VIDEO_ENCODER = "auto" if a["gpu"] else "cpu"


def encoder_name() -> str:
    """What renders right now, for the Settings window."""
    if not hasattr(engine, "gpu_encoder"):
        return "CPU (update HighlightClipper to use the graphics card)"
    if engine.VIDEO_ENCODER == "cpu":
        return "CPU"
    g = engine.gpu_encoder()
    return {"h264_amf": "AMD graphics card (AMF)", "h264_nvenc": "NVIDIA graphics card (NVENC)",
            "h264_qsv": "Intel graphics (Quick Sync)"}.get(g, "CPU (no working graphics encoder found)")


# =========================================================================== state
def now() -> float:
    return time.time()


def new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:8]}"


class Store:
    def __init__(self):
        self.lock = threading.RLock()
        self.dirty = False
        self.runtime: dict[str, dict[str, dict]] = {}     # office -> agent -> live status
        self.analyses: dict[str, object] = {}             # source job id -> engine.Analysis
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        self.data = {"version": 1, "offices": [], "jobs": []}
        if STATE_FILE.exists():
            try:
                self.data = json.loads(STATE_FILE.read_text("utf-8"))
            except (OSError, ValueError):
                shutil.copy(STATE_FILE, STATE_FILE.with_suffix(f".broken-{int(now())}.json"))
        else:
            import_jarvis(self)
        for j in self.data["jobs"]:
            if j.get("status") == "working":       # app closed mid-task: do it again
                j["status"] = "queued"
                j["progress"] = 0
        for o in self.data["offices"]:
            fill_office_defaults(o)
        apply_app_settings(self)
        self.save_now()
        threading.Thread(target=self._saver, daemon=True).start()

    # -- persistence
    def save_now(self):
        with self.lock:
            text = json.dumps(self.data, ensure_ascii=False, indent=1)
            self.dirty = False
        fd, tmp = tempfile.mkstemp(prefix=".state-", suffix=".json", dir=DATA_DIR)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(text)
        os.replace(tmp, STATE_FILE)

    def _saver(self):
        while True:
            time.sleep(1.0)
            if self.dirty:
                try:
                    self.save_now()
                except OSError:
                    pass

    def touch(self):
        self.dirty = True

    # -- lookups
    def office(self, oid: str) -> dict | None:
        return next((o for o in self.data["offices"] if o["id"] == oid), None)

    def job(self, jid: str) -> dict | None:
        return next((j for j in self.data["jobs"] if j["id"] == jid), None)

    def jobs(self, oid: str) -> list[dict]:
        return [j for j in self.data["jobs"] if j["office"] == oid]

    def add_job(self, **fields) -> dict:
        j = {"id": new_id(fields.get("kind", "job")[:2].upper()), "status": "queued",
             "progress": 0, "log": [], "created": now(), "updated": now(), "error": ""}
        j.update(fields)
        with self.lock:
            self.data["jobs"].append(j)
            self.touch()
        return j

    def log(self, j: dict, agent: str, text: str):
        with self.lock:
            j["log"] = (j.get("log") or [])[-60:] + [[now(), agent, text]]
            j["updated"] = now()
            self.touch()

    def set_rt(self, oid: str, agent: str, **kw):
        with self.lock:
            rt = self.runtime.setdefault(oid, {}).setdefault(agent, {"busy": False, "task": "", "progress": 0})
            rt.update(kw)

    def snapshot(self) -> dict:
        with self.lock:
            return json.loads(json.dumps({"offices": self.data["offices"],
                                          "jobs": self.data["jobs"][-600:],
                                          "runtime": self.runtime}))


def fill_office_defaults(o: dict):
    o.setdefault("kind", "clip")          # "clip": the video team; "research": the trend research team
    o.setdefault("color", COLORS[0])
    o.setdefault("tiktok", "")
    o.setdefault("youtube", "")
    o.setdefault("niche", "")
    o.setdefault("hashtags", "")
    o.setdefault("sources", [])
    o.setdefault("notes", "")
    o.setdefault("used_ids", [])
    o.setdefault("last_auto_scout", 0)
    s = o.setdefault("settings", {})
    for k, v in DEFAULT_SETTINGS.items():
        s.setdefault(k, v)
    b = o.setdefault("boss", {})
    b.setdefault("posts", {"tt": [], "yt": []})
    b.setdefault("refreshed", 0)
    b.setdefault("insights", [])
    b.setdefault("stats", {})
    b.setdefault("top_tags", [])
    b.setdefault("weak_tags", [])
    b.setdefault("best_window", None)
    b.setdefault("hook_rank", [])
    b.setdefault("errors", [])


def clean_handle(h: str) -> str:
    h = (h or "").strip()
    m = re.search(r"@([A-Za-z0-9._-]{2,40})", h)
    if m:
        return "@" + m.group(1)
    h = h.strip("/ ").split("/")[-1]
    return "@" + h if re.fullmatch(r"[A-Za-z0-9._-]{2,40}", h) else ""


def import_jarvis(store: Store):
    """First run: bring over the accounts (and their hashtags) from Jarvis Agent Office."""
    src = JARVIS_DIR / "office.json"
    try:
        raw = json.loads(src.read_text("utf-8"))
    except (OSError, ValueError):
        return
    for i, a in enumerate(raw.get("accounts") or []):
        if not isinstance(a, dict) or not a.get("id"):
            continue
        tags: list[str] = []
        for j in raw.get("jobs") or []:
            if isinstance(j, dict) and j.get("account") == a["id"]:
                for t in re.findall(r"#\w+", str(j.get("ttCaption", ""))):
                    if t.lower() not in [x.lower() for x in tags]:
                        tags.append(t)
        o = {"id": str(a["id"]), "name": a.get("name") or a["id"],
             "color": COLORS[i % len(COLORS)],
             "tiktok": clean_handle(a.get("handle", "")),
             "youtube": clean_handle(a.get("shorts", "")),
             "niche": a.get("niche", ""), "hashtags": " ".join(tags[:4]),
             "sources": [a["source"]] if a.get("source") else [],
             "notes": a.get("rule", "")}
        fill_office_defaults(o)
        store.data["offices"].append(o)


# =========================================================================== yt-dlp helpers
VIDEO_RE = re.compile(r"(?:[?&]v=|youtu\.be/|/shorts/|/live/|/embed/)([A-Za-z0-9_-]{11})")


def ytdlp_json(args: list[str], timeout: int = 120) -> dict:
    if not engine.YTDLP:
        raise RuntimeError("yt-dlp was not found. Install it with: winget install yt-dlp.yt-dlp")
    r = engine._run([engine.YTDLP, "-J", "--no-warnings", *args], timeout=timeout)
    if r.returncode != 0 or not r.stdout.strip():
        err = (r.stderr or "").strip().splitlines()
        raise RuntimeError(err[-1] if err else "yt-dlp could not read that.")
    return json.loads(r.stdout)


def parse_source(text: str) -> tuple[str, str]:
    s = text.strip()
    if not s:
        raise ValueError("Give Scout a @youtuber, a YouTube link, or a few search words.")
    m = VIDEO_RE.search(s)
    if m and "youtu" in s:
        return "video", f"https://www.youtube.com/watch?v={m.group(1)}"
    if re.fullmatch(r"@[A-Za-z0-9._-]{2,60}", s.split()[0]) and len(s.split()) == 1:
        return "channel", f"https://www.youtube.com/{s}/videos"
    if "youtube.com/" in s:
        base = re.sub(r"/(videos|featured|shorts|streams|playlists|about)$", "",
                      s.split("?")[0].rstrip("/"))
        if not base.startswith("http"):
            base = "https://" + base
        return "channel", base + "/videos"
    if s.startswith("http"):
        raise ValueError("Scout only reads YouTube links, @handles, or search words.")
    # YouTube's own results page sorted by upload date, videos only (sp=CAISAhAB). yt-dlp
    # dropped its "ytsearchdate" shortcut, so the search link is the reliable way to get newest first.
    return "search", "https://www.youtube.com/results?search_query=" + urllib.parse.quote_plus(s) + "&sp=CAISAhAB"


# =========================================================================== text rules
STOP = set("""a an the and or but from for with in on to of at by is are was were be been it its
this that these those i me my we our you your he she they them his her their what when how why who
just got get gets vs video videos official full new part episode ep live stream highlights clip clips
shorts short tiktok youtube best most will can not all out up off into over about after before
""".split())

HOOKS = [
    ("plain", "{t}"),
    ("wait", "Wait for it… {t}"),
    ("shock", "{t} 😳"),
    ("nobody", "Nobody expected this 💀 {t}"),
    ("end", "{t} (watch till the end)"),
    ("pov", "POV: {t}"),
]


def tidy_title(title: str, limit: int = 80) -> str:
    t = re.sub(r"\[[^\]]*\]|\([^)]*\)|#\w+", " ", title or "")
    t = t.split("|")[0]
    t = re.sub(r"[^\w\s!?'’$%&.,:\-]", " ", t)
    t = " ".join(t.split()).strip(" -:,")
    if len(t) > limit:
        t = t[:limit].rsplit(" ", 1)[0].rstrip(" -:,") + "…"
    return t or "This moment"


def make_headline(title: str) -> str:
    return tidy_title(title, 48).rstrip("…").upper()


def sentence_case(t: str) -> str:
    letters = [c for c in t if c.isalpha()]
    if letters and sum(c.isupper() for c in letters) / len(letters) > 0.6:
        t = t.lower()
        t = t[:1].upper() + t[1:]
    return t


def tag(word: str) -> str:
    w = re.sub(r"[^A-Za-z0-9]", "", word)
    return "#" + w.lower() if 2 < len(w) <= 24 else ""


def title_tags(title: str, n: int = 2) -> list[str]:
    """Hashtags from a video title: runs of Capitalised / CAPS words first ("ROB RUN" -> #robrun)."""
    t = tidy_title(title, 200)
    out: list[str] = []
    for run in re.findall(r"(?:\b[A-Z][A-Za-z0-9']+\b\s?){1,3}", t):
        words = [w for w in run.split() if w.lower() not in STOP]
        if words:
            tg = tag("".join(words))
            if tg and tg not in out:
                out.append(tg)
    if len(out) < n:
        for w in sorted(re.findall(r"[A-Za-z]{5,}", t), key=len, reverse=True):
            tg = tag(w)
            if w.lower() not in STOP and tg and tg not in out:
                out.append(tg)
            if len(out) >= n:
                break
    return out[:n]


def dedupe_tags(tags: list[str]) -> list[str]:
    seen, out = set(), []
    for t in tags:
        if t and t.lower() not in seen:
            seen.add(t.lower())
            out.append(t)
    return out


# =========================================================================== agents
def run_scout(store: Store, office: dict, job: dict):
    oid = office["id"]
    kind, url = parse_source(job["source"])
    store.set_rt(oid, "scout", task=f"Looking at {job['source']}", progress=10)
    store.log(job, "scout", f"Checking {'video' if kind == 'video' else 'channel' if kind == 'channel' else 'YouTube search'}: {job['source']}")
    picks: list[dict] = []
    if kind == "video":
        info = ytdlp_json(["--no-playlist", "--skip-download", url], timeout=180)
        picks.append({"id": info.get("id"), "title": info.get("title", "video"),
                      "creator": info.get("channel") or info.get("uploader") or "",
                      "views": info.get("view_count") or 0, "duration": info.get("duration") or 0,
                      "why": "You picked this video."})
    else:
        args = ["--flat-playlist", "--playlist-end", "20" if kind == "search" else "15", url]
        data = ytdlp_json(args, timeout=180)
        store.set_rt(oid, "scout", progress=60)
        creator_default = data.get("channel") or data.get("uploader") or ""
        used = set(office.get("used_ids") or [])
        cands = []
        for i, e in enumerate(data.get("entries") or []):
            vid, dur = e.get("id"), e.get("duration") or 0
            if not (isinstance(vid, str) and len(vid) == 11) or vid in used:
                continue
            if e.get("live_status") in ("is_live", "is_upcoming") or "/shorts/" in str(e.get("url", "")):
                continue
            if not 90 <= dur <= 4 * 3600:
                continue
            cands.append({"id": vid, "title": e.get("title") or vid,
                          "creator": e.get("channel") or e.get("uploader") or creator_default,
                          "views": e.get("view_count") or 0, "duration": dur, "rank": i})
        if not cands:
            raise RuntimeError("No new long-form uploads found there (shorts, live streams and videos "
                               "this office already used are skipped).")
        med = statistics.median([c["views"] for c in cands]) or 1
        latest = office["settings"].get("scout_pick", "latest") != "top"
        for c in cands:
            ratio = c["views"] / med
            recency = 1 - c["rank"] / max(1, len(cands))
            # YouTube lists a channel's uploads (and date-sorted search) newest first, so rank 0 is the latest
            c["score"] = -c["rank"] if latest else ratio + 0.6 * recency
            c["why"] = ("latest upload" if c["rank"] == 0 else "newest not yet clipped" if latest
                        else f"{ratio:.1f}x the usual views here" if ratio >= 1.2 else "recent upload") + \
                       f" · {c['views']:,} views"
        cands.sort(key=lambda c: c["score"], reverse=True)
        picks = cands[: int(office["settings"]["videos_per_scout"])]

    found = []
    for p in picks:
        with store.lock:
            office.setdefault("used_ids", []).append(p["id"])
            office["used_ids"] = office["used_ids"][-500:]
        store.add_job(kind="source", office=oid, stage=source_stage(office), parent=job["id"],
                      url=f"https://www.youtube.com/watch?v={p['id']}", video_id=p["id"],
                      title=p["title"], creator=p["creator"], views=p["views"],
                      duration=p["duration"], why=p["why"])
        found.append(f"“{tidy_title(p['title'], 60)}” ({p['why']})")
    job["found"] = len(found)
    job["sent_to"] = "splitter" if source_stage(office) == "split" else "highlighter"
    store.log(job, "scout", f"Sent to {job['sent_to'].title()}: " + "; ".join(found))


def source_stage(office: dict) -> str:
    return "split" if office["settings"].get("mode") == "parts" else "highlights"


def run_highlighter(store: Store, office: dict, job: dict):
    oid, s = office["id"], office["settings"]
    store.set_rt(oid, "highlighter", task=f"Reading “{tidy_title(job['title'], 40)}”", progress=5)

    def log(m):
        store.set_rt(oid, "highlighter", task=m)
        store.log(job, "highlighter", m)

    with HEAVY:
        a = engine.analyze(job["url"], n_clips=int(s["clips_per_video"]), min_len=int(s["min_len"]),
                           max_len=int(s["max_len"]), use_comments=True, audio_mode="auto",
                           skip_intro=10, log=log, allow_overflow=False)
    store.analyses[job["id"]] = a
    step = max(1, len(a.curve) // 120)
    job["curve"] = [round(max(a.curve[i:i + step]), 3) for i in range(0, len(a.curve), step)]
    job["notes"] = a.notes
    job["mode"] = "highlights"
    # every timestamp viewers wrote in comments, [(second, comments)], so the chat can say exactly
    # which were found and which became clips (older engines don't provide it)
    job["comment_times"] = [list(x) for x in (getattr(a, "comment_times", None) or [])][:300]
    hs = sorted(a.highlights, key=lambda h: h.score, reverse=True)[: int(s["clips_per_video"])]
    hs.sort(key=lambda h: h.start)
    for n, h in enumerate(hs, 1):
        store.add_job(kind="clip", office=oid, stage="edit", parent=job["id"], url=job["url"],
                      video_id=job["video_id"], title=job["title"], creator=job.get("creator", ""),
                      clip_no=n, start=h.start, end=h.end, score=h.score, reasons=h.reasons,
                      headline=make_headline(job["title"]))
    job["clips"] = len(hs)
    store.log(job, "highlighter", f"Found {len(hs)} moment(s): " + ", ".join(
        f"{engine.fmt_time(h.start)}-{engine.fmt_time(h.end)} ({', '.join(h.reasons)})" for h in hs)
        + ". " + " ".join(a.notes))


def run_splitter(store: Store, office: dict, job: dict):
    """Whole video, in order, cut into parts no longer than the office's part length.
    Cuts land on pauses in speech (from YouTube's captions) so no part stops mid-sentence."""
    oid, s = office["id"], office["settings"]
    part_len = int(s.get("part_len") or 600)
    store.set_rt(oid, "splitter", task=f"Planning parts of “{tidy_title(job['title'], 40)}”", progress=10)

    def log(m):
        store.set_rt(oid, "splitter", task=m)
        store.log(job, "splitter", m)

    with HEAVY:
        a = engine.plan_parts(job["url"], part_len, True, log)
    store.analyses[job["id"]] = a
    step = max(1, len(a.curve) // 120)
    job["curve"] = [round(max(a.curve[i:i + step]), 3) for i in range(0, len(a.curve), step)]
    job["notes"] = a.notes
    job["mode"] = "parts"
    total = len(a.highlights)
    for n, h in enumerate(a.highlights, 1):
        store.add_job(kind="clip", office=oid, stage="edit", parent=job["id"], url=job["url"],
                      video_id=job["video_id"], title=job["title"], creator=job.get("creator", ""),
                      clip_no=n, part_of=total, start=h.start, end=h.end, score=0, reasons=h.reasons,
                      headline=make_headline(job["title"]))
    job["clips"] = total
    store.log(job, "splitter", f"Cut into {total} part(s) of up to {engine.fmt_time(part_len)}: " + ", ".join(
        f"{engine.fmt_time(h.start)}-{engine.fmt_time(h.end)}" for h in a.highlights) + ". " + " ".join(a.notes))


def clip_name(job: dict) -> str:
    return f"part {job['clip_no']}/{job['part_of']}" if job.get("part_of") else f"clip {job['clip_no']}"


def analysis_for(store: Store, clip: dict):
    a = store.analyses.get(clip["parent"])
    if a is None:          # app restarted since the Highlighter ran: reload the video info
        a = engine.load_video(clip["url"])
        store.analyses[clip["parent"]] = a
    return a


def run_editor(store: Store, office: dict, job: dict):
    oid, s = office["id"], office["settings"]
    label = f"{clip_name(job)} of “{tidy_title(job['title'], 30)}”"
    store.set_rt(oid, "editor", task=f"Downloading {label}", progress=0)

    def prog(p, _line=""):
        job["progress"] = round(p, 1)
        n = store.runtime.get(oid, {}).get("editor", {}).get("active", 1)
        store.set_rt(oid, "editor", progress=round(p, 1),
                     task=("Downloading " if p < 50 else "Rendering 9:16 ") + label
                     + (f" (+{n - 1} more at once)" if n > 1 else ""))

    def log(m):
        store.log(job, "editor", m)

    with HEAVY:
        a = analysis_for(store, job)
        h = engine.Highlight(float(job["start"]), float(job["end"]), job.get("score", 0),
                             job.get("reasons", []),
                             title=(job.get("headline") or None) if s["headline"] else None,
                             label=f"Part {job['clip_no']} of {job['part_of']}" if job.get("part_of") else None)
        handle = office.get("tiktok") or office.get("youtube")
        wm = ({"text": handle, "pos": engine.BELOW_CAPTIONS, "size": "Medium"}
              if s["watermark"] and handle else None)
        out_dir = VIDEOS_ROOT / engine._safe(office["name"])
        extra = {}
        want_cover = s.get("cover", True) and hasattr(engine, "make_cover")
        if want_cover:
            extra["cover_frame"] = True
        elif s.get("cover", True):
            log("Covers need the latest HighlightClipper (git pull in its folder). Skipping the cover.")
        cta = end_text(office, job)
        if cta:
            if "cta" in inspect.signature(engine.export_short).parameters:
                extra["cta"] = cta
            else:
                log("The end text needs the latest HighlightClipper (git pull in its folder). Rendering without it.")
        files = engine.export_short(a, h, int(job["clip_no"]), str(out_dir), "1080p", s["framing"],
                                    bool(s["captions"]), False, on_progress=prog, log=log,
                                    watermark=wm, title=None, title_caps=True,
                                    show_label=bool(job.get("part_of")), **extra)
    job["file"] = files[-1]
    store.log(job, "editor", f"Rendered 1080x1920 ({engine.fmt_time(job['end'] - job['start'])}): "
              f"{os.path.basename(job['file'])}")
    job.pop("cover", None)
    if want_cover:
        try:
            make_cover(store, job)
        except Exception as e:            # a missing cover never blocks the video
            log(f"Couldn't make the cover: {e}")


def cover_text(job: dict) -> str:
    return job.get("cover_text") or job.get("headline") or make_headline(job.get("title", ""))


def make_cover(store: Store, job: dict, text: str | None = None):
    """(Re)make the cover image from the clean frame saved at render time."""
    if not job.get("file"):
        raise ValueError("The video file is gone, so there's no frame to make a cover from.")
    if text is not None:
        job["cover_text"] = " ".join(text.split())[:90]
    cover, frame = engine.cover_paths(job["file"])
    label = f"Part {job['clip_no']} of {job['part_of']}" if job.get("part_of") else None
    engine.make_cover(frame, cover, cover_text(job), label)
    job["cover"] = cover
    job["cover_v"] = int(now())
    store.log(job, "editor", f"Made the cover: “{cover_text(job)}”.")
    store.touch()


def end_text(office: dict, job: dict) -> str:
    """The call to action for the end of this video. The last part of a series has no next part,
    so it gets the "last part" text instead (when one is set)."""
    s = office["settings"]
    cta = (s.get("cta") or "").strip()
    if cta and job.get("part_of") and job.get("clip_no") == job["part_of"]:
        return (s.get("cta_last") or "").strip() or cta
    return cta


def pick_hook(office: dict, job: dict) -> tuple[str, str]:
    rank = office["boss"].get("hook_rank") or []
    n = int(hashlib.md5(job["id"].encode()).hexdigest(), 16)
    if rank and n % 10 < 7:            # 70%: the style the Boss says works best
        hid = rank[0]
    else:                              # 30%: keep testing the others
        hid = HOOKS[n % len(HOOKS)][0]
    return next(h for h in HOOKS if h[0] == hid)


def run_captioner(store: Store, office: dict, job: dict):
    store.set_rt(office["id"], "captioner", task=f"Writing caption for {clip_name(job)}", progress=50)
    boss = office["boss"]
    t = sentence_case(tidy_title(job["title"], 70))
    # Several clips from one video: number them so every caption is unique (TikTok
    # dislikes duplicates, and the Boss matches posts by caption text).
    siblings = [j for j in store.jobs(office["id"]) if j.get("kind") == "clip" and j.get("parent") == job.get("parent")]
    short = float(job.get("end", 0)) - float(job.get("start", 0)) <= 180   # Shorts are up to 3 min
    if job.get("part_of"):
        n, total = job["clip_no"], job["part_of"]
        hid, hook = "parts", f"Part {n}/{total} · {t}" + (f" (follow for Part {n + 1})" if n < total else " (final part)")
        t = f"{t} (Part {n}/{total})"
    else:
        if len(siblings) > 1 and job.get("clip_no"):
            t = f"{t} (Part {job['clip_no']})"
        hid, tpl = pick_hook(office, job)
        hook = tpl.format(t=t)
    core = re.findall(r"#\w+", office.get("hashtags", "")) or \
        [tag(w) for w in re.findall(r"\w+", office.get("niche", ""))[:1] if tag(w)]
    creator = tag(job.get("creator", ""))
    weak = {w.lower() for w in boss.get("weak_tags", [])}
    learned = [x for x in boss.get("top_tags", [])[:2]]
    base = [x for x in dedupe_tags(core + learned + [creator] + title_tags(job["title"]))
            if x.lower() not in weak or x in core]
    tt_tags = dedupe_tags(base[:5] + ["#fyp"])
    yt_tags = dedupe_tags((["#shorts"] if short else []) + base[:3])
    job["hook"] = hid
    job["caption_tt"] = f"{hook} {' '.join(tt_tags)}"
    tail = " #shorts" if short else ""
    job["yt_title"] = (t[:85] + tail) if len(t) <= 85 else t[:84] + "…" + tail
    job["caption_yt"] = f"{hook}\n\n{' '.join(yt_tags)}"
    job["hashtags"] = tt_tags
    job["platforms"] = {}
    if office.get("tiktok"):
        job["platforms"]["tt"] = {"state": "waiting"}
    if office.get("youtube"):
        job["platforms"]["yt"] = {"state": "waiting"}
    why = "numbered part" if hid == "parts" else f"hook style “{hid}”" + (" (Boss's best performer)" if boss.get("hook_rank", [None])[:1] == [hid] else "")
    store.log(job, "captioner", f"Caption ready, {why}. Hashtags: {' '.join(tt_tags)}")


# =========================================================================== uploader (semi-auto)
STUDIO_UPLOAD = {"tt": "https://www.tiktok.com/tiktokstudio/upload",
                 "yt": "https://www.youtube.com/upload"}
PLATFORM = {"tt": "TikTok", "yt": "YouTube Shorts"}


LOGIN_URL = {"tt": "https://www.tiktok.com/login?redirect_url=" +
                   "https%3A%2F%2Fwww.tiktok.com%2Ftiktokstudio%2Fupload",
             "yt": "https://accounts.google.com/ServiceLogin?service=youtube" +
                   "&continue=https%3A%2F%2Fstudio.youtube.com"}
# cookies that only exist while an account is signed in: (domain, cookie names)
LOGIN_COOKIES = {"tt": ("tiktok.com", ("sessionid", "sessionid_ss", "sid_tt")),
                 "yt": ("youtube.com", ("LOGIN_INFO", "__Secure-3PSID", "SID"))}


def browser_executable() -> str | None:
    for env in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"):
        base = os.getenv(env)
        if not base:
            continue
        for p in (Path(base) / "Google/Chrome/Application/chrome.exe",
                  Path(base) / "Microsoft/Edge/Application/msedge.exe"):
            if p.is_file():
                return str(p)
    return None


def profile_dir(office: dict) -> Path:
    """One browser profile per office, owned by Clip Office, so each office stays
    logged in to its own account. (Jarvis's profiles aren't reused: a profile made by a
    different browser can't read its saved login, which logged you out every time.)"""
    p = DATA_DIR / "profiles" / re.sub(r"[^A-Za-z0-9._-]", "_", office["id"])
    p.mkdir(parents=True, exist_ok=True)
    return p


def profile_browser(prof: Path) -> str | None:
    """Always open a profile with the browser that created it: Chrome can't decrypt
    Edge's saved logins and vice versa."""
    pin = prof / "clipoffice-browser.txt"
    try:
        exe = pin.read_text("utf-8").strip()
        if exe and os.path.isfile(exe):
            return exe
    except OSError:
        pass
    exe = browser_executable()
    if exe:
        try:
            pin.write_text(exe, "utf-8")
        except OSError:
            pass
    return exe


def open_in_profile(office: dict, url: str):
    prof = profile_dir(office)
    exe = profile_browser(prof)
    if exe:
        subprocess.Popen([exe, f"--user-data-dir={prof}", "--profile-directory=Default",
                          "--no-first-run", "--no-default-browser-check", url])
    else:
        os.startfile(url)  # type: ignore[attr-defined]


def open_studio(office: dict, platform: str):
    open_in_profile(office, STUDIO_UPLOAD[platform])


def open_login(office: dict, platform: str):
    if platform not in LOGIN_URL:
        raise ValueError("Unknown platform.")
    _login_cache.pop(office["id"], None)
    open_in_profile(office, LOGIN_URL[platform])


_login_cache: dict[str, tuple[float, dict]] = {}


def _cookie_login(prof: Path, platform: str) -> bool | None:
    """True/False from the profile's cookie list (names and expiry only, values are never
    read). None when it can't be read, e.g. the office's browser window is open."""
    import sqlite3
    db = next((f for f in (prof / "Default" / "Network" / "Cookies", prof / "Default" / "Cookies")
               if f.is_file()), None)
    if db is None:
        return False
    domain, names = LOGIN_COOKIES[platform]
    with tempfile.TemporaryDirectory(prefix="clipoffice_") as tmp:
        copy = Path(tmp) / "c.db"
        try:
            shutil.copyfile(db, copy)
        except OSError:
            return None
        try:
            con = sqlite3.connect(f"file:{copy}?mode=ro", uri=True)
            try:
                rows = con.execute(
                    "SELECT expires_utc FROM cookies WHERE (host_key = ? OR host_key LIKE ?) AND name IN (%s)"
                    % ",".join("?" * len(names)), (domain, "%." + domain, *names)).fetchall()
            finally:
                con.close()
        except sqlite3.Error:
            return None
    # Chrome time: microseconds since 1601-01-01; 0 = cookie lasts until the browser closes
    now_us = (time.time() + 11644473600) * 1_000_000
    return any(e == 0 or e > now_us for (e,) in rows)


def login_status(office: dict) -> dict:
    """{'tt': True|False|None, 'yt': ...} for the platforms this office uses (cached a few s)."""
    hit = _login_cache.get(office["id"])
    if hit and time.time() - hit[0] < 8:
        return hit[1]
    prof = DATA_DIR / "profiles" / re.sub(r"[^A-Za-z0-9._-]", "_", office["id"])
    out = {}
    for plat, field in (("tt", "tiktok"), ("yt", "youtube")):
        if office.get(field):
            out[plat] = _cookie_login(prof, plat) if prof.exists() else False
    _login_cache[office["id"]] = (time.time(), out)
    return out


def reveal_file(path: str):
    if path and os.path.exists(path):
        subprocess.Popen(f'explorer /select,"{path}"')


def finish_if_done(store: Store, job: dict):
    plats = job.get("platforms") or {}
    if plats and all(p["state"] != "waiting" for p in plats.values()):
        job["stage"], job["status"] = "live", "done"
        store.log(job, "uploader", "All platforms handled. Passed to the Boss for tracking.")


def handoff(store: Store, office: dict, job: dict, platform: str, mode: str, when: str = ""):
    p = (job.get("platforms") or {}).get(platform)
    if p is None:
        raise ValueError(f"This office has no {PLATFORM.get(platform, platform)} account set.")
    if mode == "skip":
        p.update(state="skipped")
        store.log(job, "uploader", f"Skipped {PLATFORM[platform]}.")
    else:
        if mode == "schedule":
            try:
                at = datetime.strptime(when, "%Y-%m-%dT%H:%M")
            except ValueError:
                raise ValueError("Pick a date and time to schedule.")
            if at <= datetime.now():
                raise ValueError("Pick a time in the future.")
        if not job.get("file") or not os.path.exists(job["file"]):
            raise ValueError("The video file is missing. Retry the Editor step.")
        open_studio(office, platform)
        reveal_file(job["file"])
        p.update(state="scheduled" if mode == "schedule" else "handed_off", when=when, at=now())
        store.log(job, "uploader",
                  f"Opened {PLATFORM[platform]} Studio and the video's folder. " +
                  (f"Turn on Schedule in Studio and set {when.replace('T', ' ')}." if mode == "schedule"
                   else "Drag the video in, paste the caption, and Post."))
    finish_if_done(store, job)
    store.touch()


def mark_posted(store: Store, job: dict, platform: str, link: str = ""):
    p = (job.get("platforms") or {}).get(platform)
    if p is None:
        raise ValueError("Unknown platform for this video.")
    p.update(state="posted", link=link.strip(), posted_at=now())
    store.log(job, "uploader", f"Marked as posted on {PLATFORM[platform]}." + (f" {link}" if link else ""))
    finish_if_done(store, job)
    trash_if_posted(store, job)
    store.touch()


# =========================================================================== trash can
# A posted video's file only takes up space, so once it is live everywhere it was meant to go it
# moves to Videos/ClipOffice/Trash/<office>. The trash can empties itself after a few days (or you
# empty it); until then Restore puts the file back.
def _fmt_bytes(n: float) -> str:
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return f"{n:.0f} {unit}" if unit in ("B", "KB") else f"{n:.1f} {unit}"
        n /= 1024


def is_posted_everywhere(job: dict) -> bool:
    plats = job.get("platforms") or {}
    states = [p.get("state") for p in plats.values()]
    return bool(states) and "posted" in states and all(st in ("posted", "skipped") for st in states)


def trash_if_posted(store: Store, job: dict) -> bool:
    office = store.office(job.get("office", ""))
    if not office or not office["settings"].get("auto_trash") or job.get("keep") or not is_posted_everywhere(job):
        return False
    return move_to_trash(store, office, job, "it's posted")


def move_to_trash(store: Store, office: dict, job: dict, why: str) -> bool:
    f = job.get("file") or ""
    if not f or not os.path.isfile(f):
        return False
    size = os.path.getsize(f)
    days = int(office["settings"].get("trash_days", 3))
    try:
        if days <= 0:
            os.remove(f)
            job["trash"] = {"name": os.path.basename(f), "size": size, "size_text": _fmt_bytes(size), "why": why, "ts": now(), "deleted": now()}
            msg = f"Deleted the video file because {why} ({_fmt_bytes(size)} freed)."
        else:
            folder = TRASH_ROOT / engine._safe(office["name"])
            folder.mkdir(parents=True, exist_ok=True)
            dest = folder / os.path.basename(f)
            n = 1
            while dest.exists():
                dest = folder / f"{Path(f).stem} ({n}){Path(f).suffix}"
                n += 1
            try:
                shutil.move(f, dest)
            except OSError:
                if os.path.exists(f) and dest.exists():      # half-done copy of a file that's still open
                    try: os.remove(dest)
                    except OSError: pass
                raise
            job["trash"] = {"name": os.path.basename(f), "size": size, "size_text": _fmt_bytes(size), "why": why, "ts": now(), "path": str(dest), "orig": f}
            msg = (f"Moved the video file to the trash can because {why}. It's deleted for good in "
                   f"{days} day{'s' if days != 1 else ''} ({_fmt_bytes(size)}).")
    except OSError:
        return False            # e.g. still open in the browser's upload; tried again later
    job["file"] = ""
    for extra in engine.cover_paths(f) if hasattr(engine, "cover_paths") else ():
        try:
            os.remove(extra)
        except OSError:
            pass
    job.pop("cover", None)
    store.log(job, "uploader", msg)
    store.touch()
    return True


def restore_from_trash(store: Store, job: dict):
    t = job.get("trash") or {}
    if t.get("deleted") or not t.get("path") or not os.path.isfile(t["path"]):
        raise ValueError("That video was already deleted for good, so it can't be restored. Re-render it instead.")
    dest = Path(t.get("orig") or (VIDEOS_ROOT / t["name"]))
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists():
        dest = dest.with_name(f"{dest.stem} (restored){dest.suffix}")
    shutil.move(t["path"], dest)
    job["file"], job["keep"] = str(dest), True        # restored on purpose: don't trash it again
    job.pop("trash", None)
    store.log(job, "uploader", "Restored the video file from the trash can. It stays until you remove it.")
    store.touch()


def purge_trash(store: Store, office: dict, everything: bool = False) -> int:
    """Delete trash older than the office's limit (or all of it). Returns bytes freed."""
    days = int(office["settings"].get("trash_days", 3))
    freed = 0
    for j in store.jobs(office["id"]):
        t = j.get("trash")
        if not t or t.get("deleted") or not t.get("path"):
            continue
        if everything or now() - t["ts"] >= days * 86400:
            try:
                if os.path.exists(t["path"]):
                    os.remove(t["path"])
            except OSError:
                continue
            t["deleted"] = now()
            freed += t.get("size", 0)
            store.log(j, "uploader", "Emptied from the trash can: deleted for good.")
    if freed:
        store.touch()
    return freed


def trash_info(store: Store, office: dict) -> dict:
    items, held, freed = [], 0, 0
    for j in store.jobs(office["id"]):
        t = j.get("trash")
        if not t:
            continue
        if t.get("deleted"):
            freed += t.get("size", 0)
        else:
            held += t.get("size", 0)
            items.append(j["id"])
    return {"count": len(items), "bytes": held, "freed": freed, "size": _fmt_bytes(held),
            "freed_text": _fmt_bytes(freed), "items": items}


def sweep_trash(store: Store, office: dict):
    """Every minute: bin posted videos (also ones posted before this existed, or whose file was
    busy last time) and empty what's past its days."""
    for j in store.jobs(office["id"]):
        if j.get("stage") == "live" and j.get("file"):
            trash_if_posted(store, j)
    purge_trash(store, office)


# =========================================================================== boss (analytics)
def norm(t: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (t or "").lower())


def boss_refresh(store: Store, office: dict):
    oid = office["id"]
    store.set_rt(oid, "boss", busy=True, task="Reading your latest post numbers", progress=20)
    posts = {"tt": [], "yt": []}
    errors = []
    try:
        if office.get("tiktok"):
            h = office["tiktok"].lstrip("@")
            try:
                d = ytdlp_json(["--flat-playlist", "--playlist-end", "40", f"https://www.tiktok.com/@{h}"])
                for e in d.get("entries") or []:
                    pid = str(e.get("id", ""))
                    ts = (int(pid) >> 32) if pid.isdigit() else (e.get("timestamp") or 0)
                    posts["tt"].append({"id": pid, "title": e.get("title") or e.get("description") or "",
                                        "views": e.get("view_count") or 0, "likes": e.get("like_count") or 0,
                                        "comments": e.get("comment_count") or 0, "ts": ts,
                                        "url": f"https://www.tiktok.com/@{h}/video/{pid}"})
            except Exception as err:   # noqa: BLE001
                errors.append(f"TikTok: {err}")
        store.set_rt(oid, "boss", progress=60)
        if office.get("youtube"):
            h = office["youtube"].lstrip("@")
            try:
                d = ytdlp_json(["--flat-playlist", "--playlist-end", "40", f"https://www.youtube.com/@{h}/shorts"])
                for e in d.get("entries") or []:
                    posts["yt"].append({"id": e.get("id"), "title": e.get("title") or "",
                                        "views": e.get("view_count") or 0, "likes": 0, "comments": 0,
                                        "ts": 0, "url": f"https://www.youtube.com/shorts/{e.get('id')}"})
            except Exception as err:   # noqa: BLE001
                errors.append(f"YouTube: {err}")
        with store.lock:
            b = office["boss"]
            b["posts"], b["errors"], b["refreshed"] = posts, errors, now()
            match_posts(store, office)
            compute_insights(store, office)
            store.touch()
    finally:
        store.set_rt(oid, "boss", busy=False, task="", progress=0)


def match_posts(store: Store, office: dict):
    """Link our handed-off videos to the real posts by caption text, and copy their views."""
    claimed: set[tuple[str, str]] = set()
    jobs = store.jobs(office["id"])
    for j in jobs:                      # posts already linked to a clip stay with that clip
        for plat, p in (j.get("platforms") or {}).items():
            if p.get("state") == "posted" and p.get("link"):
                for post in office["boss"]["posts"].get(plat, []):
                    if post["id"] and str(post["id"]) in p["link"]:
                        claimed.add((plat, str(post["id"])))
    for j in jobs:
        for plat, p in (j.get("platforms") or {}).items():
            if p.get("state") in ("waiting", "skipped", None):
                continue                # never uploaded: can't be one of the live posts
            cap = j.get("caption_tt") if plat == "tt" else j.get("yt_title")
            key = norm(re.sub(r"#\w+", " ", cap or ""))
            part = re.search(r"\(Part (\d+)\)", cap or "")
            if not key:
                continue
            for post in office["boss"]["posts"].get(plat, []):
                pid, ptxt = str(post["id"]), norm(post["title"])
                own = bool(p.get("link")) and pid in p["link"]
                if not own and (plat, pid) in claimed:
                    continue
                text_ok = key[:30] in ptxt and (not part or f"part{part.group(1)}" in ptxt)
                if own or text_ok:
                    claimed.add((plat, pid))
                    if p["state"] != "posted":
                        p["state"] = "posted"
                        p["posted_at"] = now()
                        store.log(j, "boss", f"Found it live on {PLATFORM[plat]}: {post['url']}")
                    p["link"] = post["url"]
                    p["views"] = post["views"]
                    p["likes"] = post["likes"]
                    break
        finish_if_done(store, j) if j.get("stage") == "upload" else None
        trash_if_posted(store, j)


def avg(xs):
    return sum(xs) / len(xs) if xs else 0


def compute_insights(store: Store, office: dict):
    b = office["boss"]
    tt, yt = b["posts"].get("tt", []), b["posts"].get("yt", [])
    allp = [dict(p, plat="tt") for p in tt] + [dict(p, plat="yt") for p in yt]
    ins: list[dict] = []

    def say(agent, kind, text):
        ins.append({"agent": agent, "kind": kind, "text": text})

    if not allp:
        b["stats"] = {"posts": 0}
        b["insights"] = [{"agent": "boss", "kind": "tip",
                          "text": "No public posts found yet. Post a few clips, then refresh me."}]
        return
    views = [p["views"] for p in allp]
    mean, med = avg(views), statistics.median(views)
    best = max(allp, key=lambda p: p["views"])
    ordered = sorted(tt, key=lambda p: p["ts"], reverse=True) if tt else yt
    chart = [{"label": tidy_title(p["title"], 24), "views": p["views"]} for p in ordered[:12]][::-1]
    b["stats"] = {"posts": len(allp), "avg": round(mean), "median": round(med),
                  "best": {"title": tidy_title(best["title"], 70), "views": best["views"], "url": best["url"]},
                  "tt_posts": len(tt), "yt_posts": len(yt), "chart": chart}
    say("boss", "good", f"Best post so far: “{tidy_title(best['title'], 60)}” with {best['views']:,} views "
        f"({best['views'] / max(1, mean):.1f}x your average).")

    # momentum
    if len(ordered) >= 6:
        recent, before = avg([p["views"] for p in ordered[:3]]), avg([p["views"] for p in ordered[3:8]])
        if before and recent > before * 1.3:
            say("boss", "good", f"Momentum is up: your last 3 posts average {recent:,.0f} views vs {before:,.0f} before.")
        elif before and recent < before * 0.7:
            say("boss", "warn", f"Last 3 posts average {recent:,.0f} views, down from {before:,.0f}. "
                "Try a different creator or a stronger first 2 seconds.")

    # hashtags
    by_tag: dict[str, list[int]] = {}
    for p in allp:
        # {3,} skips stubs like "#t" left when a long post title gets cut off
        for t in set(re.findall(r"#\w{3,}\b", p["title"].lower())):
            by_tag.setdefault(t, []).append(p["views"])
    rated = [(t, avg(v), len(v)) for t, v in by_tag.items() if len(v) >= 2 and t not in ("#fyp", "#shorts")]
    good = sorted([r for r in rated if r[1] > mean * 1.15], key=lambda r: r[1], reverse=True)[:3]
    weak = sorted([r for r in rated if r[1] < mean * 0.6 and r[2] >= 3], key=lambda r: r[1])[:2]
    b["top_tags"] = [t for t, _, _ in good]
    b["weak_tags"] = [t for t, _, _ in weak]
    if good:
        say("captioner", "good", "Hashtags that pull above average: " +
            ", ".join(f"{t} ({v:,.0f} avg)" for t, v, _ in good) + ". I'll keep adding them.")
    if weak:
        say("captioner", "warn", "These hashtags trail your average: " +
            ", ".join(f"{t} ({v:,.0f} avg)" for t, v, _ in weak) + ". Dropping them unless they're core tags.")

    # posting time (TikTok ids carry the post time)
    win: dict[int, list[int]] = {}
    for p in tt:
        if p["ts"]:
            win.setdefault(datetime.fromtimestamp(p["ts"]).hour // 3, []).append(p["views"])
    rated_w = [(w, avg(v)) for w, v in win.items() if len(v) >= 2]
    if len(rated_w) >= 2:
        w, v = max(rated_w, key=lambda r: r[1])
        b["best_window"] = [w * 3, w * 3 + 3]
        say("uploader", "good", f"Posts made between {fmt_hour(w * 3)} and {fmt_hour(w * 3 + 3)} average "
            f"{v:,.0f} views, your best time window. I'll suggest it when you schedule.")
    else:
        b["best_window"] = None
        say("uploader", "tip", "Not enough posts at different times to find your best hour yet. "
            "Until then I suggest 7-10 PM, a common evening peak. Try a few different times.")

    # what our own pipeline learned: clip length, source creator, hook style, series
    mine = []
    for j in store.jobs(office["id"]):
        for p in (j.get("platforms") or {}).values():
            if p.get("state") == "posted" and p.get("views") is not None and j.get("end"):
                mine.append((j, p["views"]))
    if len(mine) >= 3:
        buckets: dict[str, list[int]] = {}
        for j, v in mine:
            L = j["end"] - j["start"]
            buckets.setdefault("under 30s" if L < 30 else "30-45s" if L < 45 else "45s+", []).append(v)
        bl = [(k, avg(v)) for k, v in buckets.items() if len(v) >= 2]
        if len(bl) >= 2:
            k, v = max(bl, key=lambda r: r[1])
            say("editor", "good", f"Clips {k} do best ({v:,.0f} avg views). Consider tuning min/max clip length to match.")
        creators: dict[str, list[int]] = {}
        hooks: dict[str, list[int]] = {}
        for j, v in mine:
            creators.setdefault(j.get("creator") or "?", []).append(v)
            if j.get("hook"):
                hooks.setdefault(j["hook"], []).append(v)
        cr = sorted(((c, avg(v), len(v)) for c, v in creators.items()), key=lambda r: r[1], reverse=True)
        if len(cr) >= 2:
            say("scout", "good", f"Clips from {cr[0][0]} average {cr[0][1]:,.0f} views, your strongest source. "
                f"{cr[-1][0]} is weakest ({cr[-1][1]:,.0f}).")
        hr = sorted(((h, avg(v)) for h, v in hooks.items() if len(v) >= 2), key=lambda r: r[1], reverse=True)
        b["hook_rank"] = [h for h, _ in hr]
        if hr:
            say("captioner", "good", f"Hook style “{hr[0][0]}” performs best ({hr[0][1]:,.0f} avg). "
                "I'll use it 70% of the time and keep testing others.")
    else:
        say("boss", "tip", "Once 3+ of this office's clips are posted and matched, I'll also compare "
            "clip length, source creator and caption hook style.")

    series = [p["views"] for p in allp if re.search(r"part \d", p["title"].lower())]
    single = [p["views"] for p in allp if not re.search(r"part \d", p["title"].lower())]
    if len(series) >= 2 and len(single) >= 2:
        better = "Multi-part series" if avg(series) > avg(single) else "Single highlights"
        say("scout", "tip", f"{better} do better for you ({avg(series):,.0f} avg for parts vs "
            f"{avg(single):,.0f} for singles).")

    eng = [(p["likes"] + p["comments"]) / p["views"] for p in tt if p["views"] >= 50 and p["likes"]]
    if eng:
        say("boss", "tip", f"Average engagement on TikTok: {avg(eng) * 100:.1f}% likes+comments per view.")
    b["insights"] = ins


def fmt_hour(h: int) -> str:
    h %= 24
    return f"{(h % 12) or 12} {'AM' if h < 12 else 'PM'}"


def suggested_slot(office: dict) -> str:
    """Next start of the Boss's best posting window (or 7 PM), as a datetime-local string."""
    w = office["boss"].get("best_window") or [19, 22]
    t = datetime.now().replace(minute=0, second=0, microsecond=0)
    t = t.replace(hour=w[0])
    if t <= datetime.now() + timedelta(minutes=20):
        t += timedelta(days=1)
    return t.strftime("%Y-%m-%dT%H:%M")


def _fmt_slot(t: datetime) -> str:
    t = t.replace(second=0, microsecond=0)
    t += timedelta(minutes=(5 - t.minute % 5) % 5)          # round up to 5 minutes
    return t.strftime("%Y-%m-%dT%H:%M")


def part_slots(store: Store, office: dict) -> dict:
    """Suggested schedule times for parts waiting to go out: Part 1 in the Boss's best window,
    every later part `part_gap` hours after the part before it (its scheduled or posted time).
    Returns {job id: {platform: [when, why]}}."""
    gap = timedelta(hours=office["settings"].get("part_gap", 3))
    soon = datetime.now() + timedelta(minutes=20)
    series: dict[str, list] = {}
    for j in store.jobs(office["id"]):
        if j.get("kind") == "clip" and j.get("part_of"):
            series.setdefault(j.get("parent"), []).append(j)
    out = {}
    for parts in series.values():
        parts.sort(key=lambda j: j["clip_no"])
        for p in ("tt", "yt"):
            prev, prev_no = None, 0      # the time the part before this one goes out
            for j in parts:
                st = (j.get("platforms") or {}).get(p)
                if not st:
                    continue
                if st["state"] == "scheduled" and st.get("when"):
                    prev, prev_no = datetime.strptime(st["when"], "%Y-%m-%dT%H:%M"), j["clip_no"]
                    continue
                if st["state"] in ("handed_off", "posted"):
                    prev, prev_no = datetime.fromtimestamp(st.get("at") or now()), j["clip_no"]
                    continue
                if st["state"] != "waiting":
                    continue
                if prev is None:
                    t = datetime.strptime(suggested_slot(office), "%Y-%m-%dT%H:%M")
                    why = "Part 1 goes out in your best window." if j["clip_no"] == 1 else "First part not out yet: best window."
                else:
                    t = prev + gap
                    h = int(gap.total_seconds() // 3600)
                    why = f"{h} h after Part {prev_no}."
                    if t < soon:
                        t = soon.replace(second=0, microsecond=0) + timedelta(minutes=(5 - soon.minute % 5) % 5)
                        why = f"Part {prev_no} is out over {h} h ago: post this soon."
                out.setdefault(j["id"], {})[p] = [_fmt_slot(t), why]
                prev, prev_no = t, j["clip_no"]
    return out


# =========================================================================== work loop
RUNNERS = {"scout": run_scout, "highlights": run_highlighter, "split": run_splitter,
           "edit": run_editor, "caption": run_captioner}
NEXT_STAGE = {"edit": "caption", "caption": "upload"}


class Office:
    """Starts worker threads for every agent of every office. The Editor gets as many workers as
    the "videos at once" setting, so several clips render side by side; the others get one."""

    def __init__(self, store: Store):
        self.store = store
        self.threads: dict[tuple, threading.Thread] = {}
        self.swept: dict[str, float] = {}
        threading.Thread(target=self._supervise, daemon=True).start()

    def _supervise(self):
        while True:
            with self.store.lock:
                offices = list(self.store.data["offices"])
            for o in offices:
                if o.get("kind") == "research":    # its own team runs in office_research
                    continue
                for stage in RUNNERS:
                    for i in range(self._workers(stage)):
                        key = (o["id"], stage, i)
                        t = self.threads.get(key)
                        if not t or not t.is_alive():
                            t = threading.Thread(target=self._agent_loop, args=key, daemon=True)
                            self.threads[key] = t
                            t.start()
                self._timers(o)
            time.sleep(2)

    def _timers(self, o: dict):
        if now() - self.swept.get(o["id"], 0) > 60:
            self.swept[o["id"]] = now()
            try:
                sweep_trash(self.store, o)
            except Exception:   # noqa: BLE001 - never stop the office over housekeeping
                pass
        s = o["settings"]
        hrs = float(s.get("auto_scout_hours") or 0)
        if hrs > 0 and o.get("sources") and now() - o.get("last_auto_scout", 0) > hrs * 3600:
            o["last_auto_scout"] = now()
            for src in o["sources"]:
                self.store.add_job(kind="scout", office=o["id"], stage="scout", source=src, auto=True)
        b = o["boss"]
        rt = self.store.runtime.get(o["id"], {}).get("boss", {})
        if (o.get("tiktok") or o.get("youtube")) and now() - b.get("refreshed", 0) > 3 * 3600 \
                and not rt.get("busy") and now() - b.get("tried", 0) > 3600:
            b["tried"] = now()
            threading.Thread(target=boss_refresh, args=(self.store, o), daemon=True).start()

    def _workers(self, stage: str) -> int:
        return int(self.store.data.get("app", {}).get("parallel", 2)) if stage == "edit" else 1

    def _agent_loop(self, oid: str, stage: str, worker: int = 0):
        agent = STAGE_AGENT[stage]
        st = self.store
        while True:
            office = st.office(oid)
            if office is None or worker >= self._workers(stage):   # setting lowered: retire
                return
            with st.lock:
                job = next((j for j in st.data["jobs"] if j["office"] == oid and j["stage"] == stage
                            and j["status"] == "queued"), None)
                if job:
                    job["status"], job["progress"], job["error"] = "working", 0, ""
                    st.touch()
            if not job:
                if not st.runtime.get(oid, {}).get(agent, {}).get("active"):
                    st.set_rt(oid, agent, busy=False, task="", progress=0)
                time.sleep(1.0)
                continue
            with st.lock:
                active = st.runtime.get(oid, {}).get(agent, {}).get("active", 0) + 1
            st.set_rt(oid, agent, busy=True, task="Starting…", progress=0, job=job["id"], active=active)
            try:
                RUNNERS[stage](st, office, job)
                with st.lock:
                    if stage in NEXT_STAGE:
                        job["stage"] = NEXT_STAGE[stage]
                        job["status"] = "waiting" if job["stage"] == "upload" else "queued"
                        job["progress"] = 0
                    else:
                        job["status"] = "done"
                    st.touch()
            except Exception as err:   # noqa: BLE001  - show any failure on the job card
                msg = str(err).strip() or err.__class__.__name__
                with st.lock:
                    job["status"], job["error"] = "error", msg[:600]
                st.log(job, agent, "Problem: " + msg[:600])
            finally:
                with st.lock:
                    left = max(0, st.runtime.get(oid, {}).get(agent, {}).get("active", 1) - 1)
                    if left:
                        st.set_rt(oid, agent, active=left)
                    else:
                        st.set_rt(oid, agent, busy=False, task="", progress=0, job=None, active=0)
