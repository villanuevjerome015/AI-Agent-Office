"""The Research office: a team that studies what is trending on YouTube Shorts and TikTok and turns
it into ideas for new offices, plus tips for the offices you already run.

One research run, step by step (each step is one agent at a desk):
  * Shorts Scout  - searches YouTube for Shorts uploaded this week, sorted by views, for every topic
                    on the watch list and every clip office's niche; then reads the details of the
                    strongest ones (upload time, likes, comments, channel size).
  * TikTok Watcher - reads TikTok Creative Center, TikTok's own public trend charts (hashtags, songs,
                    creators) for the chosen country. No login, so no posting account is touched.
  * Analyst       - scores each topic: views per day, engagement, small channels breaking out,
                    whether clip channels are winning, and TikTok overlap. Compares with earlier runs.
  * Source Digger - finds long YouTube videos (this month, most viewed) for the best topics: those
                    creators are what a new clip office would clip.
  * Strategist    - turns it all into office ideas and per-office tips. Uses Claude through the
                    owner's own Claude plan (Claude Code) when available, else fixed rules.
  * Head of Research - files the report and sends each clip office its tips.

Runs once a day at the chosen hour, or on demand. Everything here only reads public pages.
"""
from __future__ import annotations

import html
import json
import math
import re
import statistics
import subprocess
import tempfile
import threading
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from html.parser import HTMLParser
from pathlib import Path

import office_core as core
import office_chat as chat

AGENTS = ["yt", "tt", "analyst", "digger", "strategist", "lead"]
REPORT_DIR = core.DATA_DIR / "research"

DEFAULT_TOPICS = [
    "gaming", "fortnite", "minecraft", "gta 6", "streamer highlights", "podcast clips",
    "funny moments", "basketball", "football", "boxing ufc", "anime", "movie scenes",
    "comedy skits", "motivation", "money finance", "ai tech", "cars", "cooking",
    "fitness gym", "true crime", "history facts", "celebrity news",
]
COUNTRIES = {"US": "United States", "PH": "Philippines", "GB": "United Kingdom", "CA": "Canada",
             "AU": "Australia", "IN": "India", "ID": "Indonesia", "MY": "Malaysia", "SG": "Singapore",
             "DE": "Germany", "FR": "France", "BR": "Brazil", "MX": "Mexico", "JP": "Japan", "KR": "South Korea"}
DEFAULT_SETTINGS = {"country": "US", "run_hour": 8, "auto": True, "topics": DEFAULT_TOPICS, "per_topic": 20}

# YouTube search filters (the "sp" value of a results page):
SHORTS_SP = "CAMSBggDEAEYAQ%3D%3D"    # this week, under 4 minutes, videos, sorted by view count
LONG_SP = "CAMSBggEEAEYAg%3D%3D"      # this month, over 20 minutes, videos, sorted by view count
CLIP_RE = re.compile(r"\b(clips?|highlights?|moments|podcast|best of|compilation|reacts?)\b", re.I)
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
      "Chrome/131.0 Safari/537.36")

RUNNING: dict[str, bool] = {}
_reports: dict[str, dict] = {}         # office id -> latest report (also on disk)


# =========================================================================== office state
def is_research(o: dict) -> bool:
    return o.get("kind") == "research"


def fill_defaults(o: dict):
    o.setdefault("kind", "clip")
    if not is_research(o):
        return
    r = o.setdefault("research", {})
    for k, v in DEFAULT_SETTINGS.items():
        r.setdefault(k, list(v) if isinstance(v, list) else v)
    st = o.setdefault("rstate", {})
    st.setdefault("last_run", 0)
    st.setdefault("last_day", "")
    st.setdefault("version", 0)
    st.setdefault("log", [])
    st.setdefault("history", [])
    st.setdefault("errors", [])
    st.setdefault("status", "")


def report(oid: str) -> dict | None:
    if oid not in _reports:
        f = REPORT_DIR / f"{oid}.json"
        try:
            _reports[oid] = json.loads(f.read_text("utf-8"))
        except (OSError, ValueError):
            return None
    return _reports.get(oid)


def tips_for_all(store: core.Store) -> dict:
    """Clip office id -> {from, ts, tips, sources}: what Research found for that office."""
    out = {}
    for o in store.data["offices"]:
        if not is_research(o):
            continue
        rep = report(o["id"])
        if not rep:
            continue
        for oid, t in (rep.get("offices") or {}).items():
            if oid in out and out[oid]["ts"] > rep.get("ts", 0):
                continue
            out[oid] = {"from": o["name"], "from_id": o["id"], "ts": rep.get("ts", 0),
                        "tips": t.get("tips", []), "sources": t.get("sources", []),
                        "shorts": t.get("shorts", [])[:3]}
    return out


# =========================================================================== small helpers
class _Log:
    def __init__(self, store: core.Store, o: dict):
        self.store, self.o = store, o

    def __call__(self, agent: str, text: str):
        with self.store.lock:
            st = self.o["rstate"]
            st["log"] = st["log"][-150:] + [[core.now(), agent, text]]
            self.store.touch()

    def busy(self, agent: str, task: str, progress: float | None = None):
        for a in AGENTS:
            if a != agent:
                self.store.set_rt(self.o["id"], a, busy=False, task="", progress=0)
        self.store.set_rt(self.o["id"], agent, busy=True, task=task, progress=progress or 0)
        self.store.set_rt(self.o["id"], "_run", step=agent, running=True)


def _search(query: str, sp: str, n: int) -> list[dict]:
    url = ("https://www.youtube.com/results?search_query=" + urllib.parse.quote_plus(query) + "&sp=" + sp)
    data = core.ytdlp_json(["--flat-playlist", "--playlist-end", str(n), url], timeout=120)
    return [e for e in data.get("entries") or [] if e and e.get("id")]


def _num(x) -> float:
    try:
        return float(x or 0)
    except (TypeError, ValueError):
        return 0.0


def _channel_ref(e: dict) -> str:
    """'@handle' when YouTube gives one, else the channel link (both work as office sources)."""
    for k in ("uploader_url", "channel_url", "uploader_id"):
        v = e.get(k) or ""
        m = re.search(r"(@[A-Za-z0-9._-]{2,60})", v)
        if m:
            return m.group(1)
    if e.get("channel_id"):
        return f"https://www.youtube.com/channel/{e['channel_id']}"
    return e.get("channel_url") or ""


def _short(v: dict) -> dict:
    return {k: v.get(k) for k in ("id", "title", "channel", "views", "vpd", "eng", "subs", "age_h", "topic", "clip_ch")
            if v.get(k) is not None}


def _words(text: str) -> list[str]:
    return [w for w in re.findall(r"[a-z0-9]{3,}", (text or "").lower()) if w not in core.STOP]


def _median(xs):
    xs = [x for x in xs if x is not None]
    return statistics.median(xs) if xs else None


# =========================================================================== 1. Shorts Scout
def scan_shorts(log: _Log, queries: list[tuple[str, str]], per_topic: int) -> tuple[dict, list[str]]:
    """queries: [(key, search words)]. Returns ({key: [video...]}, errors)."""
    out: dict[str, list[dict]] = {}
    errors: list[str] = []
    done = [0]

    def one(item):
        key, q = item
        try:
            vids = []
            for e in _search(q + " #shorts", SHORTS_SP, per_topic):
                dur = e.get("duration")
                if dur and dur > 180:
                    continue
                vids.append({"id": e["id"], "title": e.get("title") or "", "channel": e.get("channel") or e.get("uploader") or "",
                             "channel_ref": _channel_ref(e), "views": int(_num(e.get("view_count"))),
                             "duration": dur, "topic": key})
            out[key] = vids
        except Exception as err:   # noqa: BLE001 - one bad search shouldn't stop the run
            errors.append(f"YouTube search “{q}”: {str(err)[:120]}")
            out[key] = []
        done[0] += 1
        log.busy("yt", f"Searching Shorts: {q}", 100 * done[0] / len(queries))

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(one, queries))
    return out, errors


def read_details(log: _Log, vids: list[dict]) -> int:
    """Fill upload time, likes, comments and channel size for the given videos (in place)."""
    done, ok = [0], [0]

    def one(v):
        try:
            d = core.ytdlp_json(["--skip-download", "--no-playlist", f"https://www.youtube.com/shorts/{v['id']}"], timeout=90)
            ts = d.get("timestamp") or (datetime.strptime(d["upload_date"], "%Y%m%d").timestamp()
                                        if d.get("upload_date") else None)
            v.update(ts=ts, likes=d.get("like_count"), comments=d.get("comment_count"),
                     subs=d.get("channel_follower_count"), views=int(_num(d.get("view_count")) or v["views"]),
                     tags=(d.get("tags") or [])[:12], channel=d.get("channel") or v["channel"],
                     channel_ref=_channel_ref(d) or v.get("channel_ref", ""))
            ok[0] += 1
        except Exception:   # noqa: BLE001 - keep the search numbers
            pass
        done[0] += 1
        log.busy("yt", f"Reading video details {done[0]}/{len(vids)}", 100 * done[0] / max(1, len(vids)))

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(one, vids))
    return ok[0]


# =========================================================================== 2. TikTok Watcher
TT_BASE = "https://ads.tiktok.com/business/creativecenter/inspiration/popular"
TT_PAGES = {"hashtags": TT_BASE + "/hashtag/pc/en?countryCode={c}&period=7",
            "songs": TT_BASE + "/music/pc/en?countryCode={c}&period=7",
            "creators": TT_BASE + "/creator/pc/en?countryCode={c}"}


def _get(url: str, timeout: int = 30) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Language": "en-US,en;q=0.9"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")


def _render_page(url: str) -> str:
    """Let a headless Chrome/Edge run the page's scripts, then return the finished page."""
    exe = core.browser_executable()
    if not exe:
        return ""
    with tempfile.TemporaryDirectory() as prof:
        try:
            r = subprocess.run([exe, "--headless=new", "--disable-gpu", "--no-first-run", "--mute-audio",
                                f"--user-data-dir={prof}", f"--user-agent={UA}",
                                "--virtual-time-budget=20000", "--dump-dom", url],
                               capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=90,
                               creationflags=0x08000000 if core.os.name == "nt" else 0)
            return r.stdout or ""
        except (OSError, subprocess.TimeoutExpired):
            return ""


def _walk(x, found: list):
    if isinstance(x, dict):
        found.append(x)
        for v in x.values():
            _walk(v, found)
    elif isinstance(x, list):
        for v in x:
            _walk(v, found)


def _pick(d: dict, *names):
    for n in names:
        for k, v in d.items():
            if k.lower().replace("_", "") == n.lower().replace("_", ""):
                return v
    return None


def parse_tiktok(page: str, kind: str) -> list[dict]:
    """Pull trend rows out of a Creative Center page: first from the page's embedded data, else from
    the visible text (hashtags only)."""
    dicts: list[dict] = []
    for m in re.finditer(r'<script[^>]*id="__NEXT_DATA__"[^>]*>(.*?)</script>', page, re.S):
        try:
            _walk(json.loads(html.unescape(m.group(1))), dicts)
        except ValueError:
            pass
    rows, seen = [], set()
    for d in dicts:
        if kind == "hashtags":
            name = _pick(d, "hashtag_name", "hashtagName")
            if not isinstance(name, str) or name.lower() in seen:
                continue
            ind = _pick(d, "industry_info", "industryInfo")
            rows.append({"name": name, "posts": _pick(d, "publish_cnt", "publishCnt"),
                         "views": _pick(d, "video_views", "videoViews"), "rank": _pick(d, "rank"),
                         "rank_diff": _pick(d, "rank_diff", "rankDiff"),
                         "new": _pick(d, "rank_diff_type", "rankDiffType") == 4,
                         "industry": (ind or {}).get("value") if isinstance(ind, dict) else None})
        elif kind == "songs":
            title = _pick(d, "title")
            author = _pick(d, "author", "author_name", "authorName")
            if not isinstance(title, str) or not isinstance(author, str) or (title + author).lower() in seen:
                continue
            name = title
            rows.append({"name": title, "author": author, "rank": _pick(d, "rank"),
                         "rank_diff": _pick(d, "rank_diff", "rankDiff")})
        else:
            name = _pick(d, "nick_name", "nickName")
            if not isinstance(name, str) or name.lower() in seen:
                continue
            rows.append({"name": name, "followers": _pick(d, "follower_cnt", "followerCnt"),
                         "likes": _pick(d, "liked_cnt", "likedCnt"), "link": _pick(d, "tt_link", "ttLink")})
        seen.add((name + (rows[-1].get("author") or "")).lower() if kind == "songs" else name.lower())
    if rows or kind != "hashtags":
        return rows[:40]

    # no embedded data: read hashtags from the page's visible text
    class Text(HTMLParser):
        def __init__(self):
            super().__init__()
            self.skip, self.parts = 0, []

        def handle_starttag(self, tag, attrs):
            if tag in ("script", "style", "noscript"):
                self.skip += 1

        def handle_endtag(self, tag):
            if tag in ("script", "style", "noscript") and self.skip:
                self.skip -= 1

        def handle_data(self, data):
            if not self.skip:
                self.parts.append(data)

    t = Text()
    t.feed(page)
    text = " ".join(t.parts)
    for m in re.finditer(r"#\s?([^\s#,.!?]{2,40})", text):
        n = m.group(1)
        if n.lower() not in seen and not re.fullmatch(r"\d+", n):
            seen.add(n.lower())
            rows.append({"name": n})
    return rows[:40]


def tiktok_trends(log: _Log, country: str) -> dict:
    out = {"hashtags": [], "songs": [], "creators": [], "ok": False, "note": ""}
    REPORT_DIR.mkdir(parents=True, exist_ok=True)
    for i, (kind, url) in enumerate(TT_PAGES.items()):
        url = url.format(c=country)
        log.busy("tt", f"Reading TikTok trending {kind} ({country})", 100 * i / len(TT_PAGES))
        rows, page = [], ""
        try:
            page = _get(url)
            rows = parse_tiktok(page, kind)
        except Exception:   # noqa: BLE001 - try the browser next
            pass
        if not rows:
            log("tt", f"The {kind} page needs its scripts to run; opening it in a hidden browser.")
            page = _render_page(url)
            rows = parse_tiktok(page, kind) if page else []
        try:
            (REPORT_DIR / f"tiktok_{kind}.html").write_text(page or "", "utf-8")   # for fixing the reader
        except OSError:
            pass
        out[kind] = rows
        log("tt", f"TikTok {kind}: {len(rows)} found" + (": " + ", ".join(
            ("#" if kind == "hashtags" else "") + r["name"] for r in rows[:8]) if rows else ""))
    out["ok"] = bool(out["hashtags"] or out["songs"])
    if not out["ok"]:
        out["note"] = ("TikTok's trend page couldn't be read this time (it may have changed or blocked the "
                       "request). The YouTube research still counts.")
    return out


# =========================================================================== 3. Analyst
def analyse(found: dict, topics: list[str], tiktok: dict, history: list) -> dict:
    nowt = time.time()
    for vids in found.values():
        for v in vids:
            age_h = (nowt - v["ts"]) / 3600 if v.get("ts") else 84     # unknown: middle of the week
            v["age_h"] = round(max(6, age_h))
            v["vpd"] = round(v["views"] / (v["age_h"] / 24))
            v["eng"] = (round((_num(v.get("likes")) + _num(v.get("comments"))) / v["views"], 4)
                        if v["views"] and v.get("likes") is not None else None)
            v["clip_ch"] = bool(CLIP_RE.search(v["channel"] + " " + v["title"]))
    tags = [h["name"].lower() for h in tiktok.get("hashtags") or []]
    prev = history[-1]["scores"] if history else {}
    out = []
    for t in topics:
        vids = sorted(found.get(t) or [], key=lambda v: -v["vpd"])
        if not vids:
            continue
        top = vids[:10]
        heat = _median([v["vpd"] for v in top]) or 0
        eng = _median([v["eng"] for v in top])
        breakouts = sum(1 for v in vids if v.get("subs") and v["subs"] < 100_000 and v["views"] >= 300_000)
        clip_share = sum(v["clip_ch"] for v in top) / len(top)
        key = t.replace(" ", "").lower()
        tt = [h for h in tags if h in key or key in h or any(len(w) >= 4 and w in h for w in t.lower().split())]
        score = round(100 * (0.40 * min(1, max(0, (math.log10(heat + 1) - 4) / 2.5))
                             + 0.20 * min(1, (eng or 0) / 0.08)
                             + 0.20 * min(1, breakouts / 4)
                             + 0.10 * clip_share
                             + 0.10 * (1 if tt else 0)))
        words: dict[str, float] = {}
        for v in top:
            for w in set(_words(v["title"]) + [x.lower() for x in v.get("tags") or []][:6]):
                if w not in t.lower():
                    words[w] = words.get(w, 0) + math.log10(v["vpd"] + 10)
        out.append({"name": t, "score": score, "delta": (score - prev[t]) if t in prev else None,
                    "heat": round(heat), "eng": eng, "breakouts": breakouts, "clip_share": round(clip_share, 2),
                    "channels": len({v["channel"] for v in top}), "tiktok": tt[:5],
                    "words": [w for w, _ in sorted(words.items(), key=lambda x: -x[1])[:8]],
                    "examples": [_short(v) for v in top[:5]]})
    out.sort(key=lambda x: -x["score"])
    allv = sorted((v for t in topics for v in found.get(t) or []), key=lambda v: -v["vpd"])
    seen, shorts = set(), []
    for v in allv:
        if v["id"] not in seen:
            seen.add(v["id"])
            shorts.append(_short(v))
    return {"topics": out, "shorts": shorts[:40]}


# =========================================================================== 4. Source Digger
def dig_sources(log: _Log, queries: list[tuple[str, str]]) -> dict:
    """Long YouTube videos that did well this month, grouped by channel: who a clip office could clip."""
    out, done = {}, [0]

    def one(item):
        key, q = item
        chans: dict[str, dict] = {}
        try:
            for e in _search(q, LONG_SP, 15):
                ref = _channel_ref(e)
                if not ref:
                    continue
                c = chans.setdefault(ref, {"ref": ref, "name": e.get("channel") or e.get("uploader") or ref,
                                           "views": 0, "videos": 0, "example": e.get("title") or ""})
                c["views"] += int(_num(e.get("view_count")))
                c["videos"] += 1
        except Exception:   # noqa: BLE001
            pass
        out[key] = sorted(chans.values(), key=lambda c: -c["views"])[:5]
        done[0] += 1
        log.busy("digger", f"Finding long videos to clip: {q}", 100 * done[0] / len(queries))

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(one, queries))
    return out


# =========================================================================== 5. Strategist
STRATEGIST = """You are the Strategist in the Research office of Clip Office, a local app where teams of \
agents ("offices") turn long YouTube videos into TikTok and YouTube Shorts uploads, one office per account. \
Each clip office has a niche, source YouTube creators it clips, hashtags, and a mode: "highlights" (best \
moments, 15-60 s) or "parts" (a whole video posted as Part 1, Part 2, ...).

From the research data on stdin, advise the owner which NEW offices to open and how the EXISTING ones can \
do better. Ground every claim in the numbers given (views per day = vpd, engagement = (likes+comments)/views, \
breakouts = small channels under 100k subscribers with 300k+ views, clip_share = share of top Shorts made by \
clip/highlight/podcast channels, tiktok = matching TikTok trending hashtags, sources = long-form creators \
found for that topic). Prefer niches where clip channels are already winning and long-form sources exist, \
because that is what this app makes. Be honest when the data is thin. Name real creators only from the data.

Reply with ONLY a JSON object, no prose around it, in this shape:
{"summary": "2-3 plain sentences on what is hot this week",
 "ideas": [{"name": "short office name", "niche": "what it posts", "score": 0-100,
            "why": "1-2 sentences", "evidence": "the key numbers", "mode": "highlights" or "parts",
            "clip_length": "e.g. 20-40 s", "hashtags": "#a #b #c #d",
            "sources": ["@handle or channel link from the data"], "hook": "a hook style that fits",
            "risk": "saturation, copyright or other caveat"}],
 "office_tips": {"<office id>": ["short, specific tip", "..."]}}
Give 4-7 ideas, best first, and 2-4 tips for each existing office listed under "offices"."""


def _parse_json(text: str) -> dict:
    m = re.search(r"\{.*\}", text, re.S)
    if not m:
        raise ValueError("no JSON in the answer")
    return json.loads(m.group(0))


def _clean_idea(i: dict) -> dict | None:
    if not isinstance(i, dict) or not i.get("name"):
        return None
    out = {k: str(i.get(k) or "")[:400] for k in ("name", "niche", "why", "evidence", "clip_length", "hook", "risk")}
    out["name"] = out["name"][:40]
    out["mode"] = "parts" if i.get("mode") == "parts" else "highlights"
    out["hashtags"] = " ".join(re.findall(r"#\w+", str(i.get("hashtags") or "")))[:200]
    src = i.get("sources") or []
    out["sources"] = [str(s)[:120] for s in (src if isinstance(src, list) else [src]) if s][:6]
    try:
        out["score"] = max(0, min(100, int(float(i.get("score") or 0))))
    except (TypeError, ValueError):
        out["score"] = 0
    return out


UPPER = {"gta", "ai", "ufc", "nba", "nfl", "mma", "asmr", "f1", "wwe", "pov", "mlb", "nhl", "fps", "rpg"}


def _office_name(topic: str) -> str:
    name = " ".join(w.upper() if w in UPPER else w.capitalize() for w in topic.split())[:30]
    return name if re.search(r"clips?|highlights?|moments", name, re.I) else name + " Clips"


def rule_ideas(an: dict, sources: dict, offices: list[dict], office_data: dict) -> dict:
    """The no-Claude version: the best-scoring topics become ideas, with the numbers spelled out."""
    ideas = []
    for t in an["topics"][:6]:
        ex = t["examples"][0] if t["examples"] else {}
        tags = ["#" + t["name"].replace(" ", "")] + ["#" + h for h in t["tiktok"][:3]]
        parts = bool(re.search(r"podcast|movie|episode|documentar|interview", t["name"]))
        ideas.append({
            "name": _office_name(t["name"]), "niche": t["name"], "score": t["score"],
            "why": (f"Top Shorts here average {t['heat']:,} views a day"
                    + (f", {t['breakouts']} small channel(s) broke out" if t["breakouts"] else "")
                    + (", and clip channels are winning" if t["clip_share"] >= 0.3 else "") + "."),
            "evidence": (f"engagement {t['eng'] * 100:.1f}%" if t["eng"] else "engagement unknown")
                        + f", {t['channels']} channels in the top 10"
                        + (f", trending on TikTok as #{', #'.join(t['tiktok'][:3])}" if t["tiktok"] else ""),
            "mode": "parts" if parts else "highlights",
            "clip_length": "10-min parts" if parts else "20-45 s", "hashtags": " ".join(dict.fromkeys(tags)),
            "sources": [c["ref"] for c in sources.get(t["name"], [])[:4]],
            "hook": f"Lead with the payoff, like “{core.tidy_title(ex.get('title', ''), 60)}”" if ex else "",
            "risk": "Check the source creators allow clipping.",
        })
    tips = {}
    for o in offices:
        d = office_data.get(o["id"]) or {}
        lst = []
        if d.get("shorts"):
            v = d["shorts"][0]
            lst.append(f"Top Short in your niche this week: “{v['title'][:70]}” by {v['channel']} "
                       f"({v['views']:,} views, ~{v['vpd']:,}/day). Study its hook and length.")
        if d.get("words"):
            lst.append("Words showing up in the hottest titles: " + ", ".join(d["words"][:6]) + ".")
        if d.get("sources"):
            lst.append("Long-form creators doing well in your niche this month: "
                       + ", ".join(c["name"] for c in d["sources"][:3]) + ". Add them as sources?")
        tips[o["id"]] = lst
    return {"summary": ("Hottest topics this week: " + ", ".join(
        f"{t['name']} ({t['score']})" for t in an["topics"][:3]) + ".") if an["topics"] else "No data this run.",
        "ideas": ideas, "office_tips": tips}


def strategize(log: _Log, an: dict, tiktok: dict, sources: dict, offices: list[dict], office_data: dict,
               country: str) -> tuple[dict, str, str]:
    log.busy("strategist", "Thinking up office ideas" + (" with Claude" if chat.claude_code_exe() else ""))
    data = {
        "country": country, "date": time.strftime("%Y-%m-%d"),
        "topics": [{k: t[k] for k in ("name", "score", "delta", "heat", "eng", "breakouts", "clip_share",
                                      "channels", "tiktok", "words")}
                   | {"examples": [{k: v.get(k) for k in ("title", "channel", "views", "vpd", "subs", "clip_ch")}
                                   for v in t["examples"][:3]],
                      "sources": [{k: c[k] for k in ("ref", "name", "views", "videos")} for c in sources.get(t["name"], [])]}
                   for t in an["topics"][:14]],
        "tiktok_hashtags": [{k: h.get(k) for k in ("name", "posts", "views", "rank_diff", "new", "industry")}
                            for h in tiktok.get("hashtags", [])[:25]],
        "tiktok_songs": [f"{s['name']} - {s.get('author', '')}" for s in tiktok.get("songs", [])[:10]],
        "offices": [{"id": o["id"], "name": o["name"], "niche": o.get("niche"), "hashtags": o.get("hashtags"),
                     "mode": o["settings"].get("mode"), "sources": o.get("sources", [])[:8],
                     "this_week": {"top_shorts": [{k: v.get(k) for k in ("title", "channel", "views", "vpd")}
                                                  for v in (office_data.get(o["id"]) or {}).get("shorts", [])[:5]],
                                   "hot_words": (office_data.get(o["id"]) or {}).get("words", []),
                                   "long_form_sources": [c["name"] + " " + c["ref"] for c in
                                                         (office_data.get(o["id"]) or {}).get("sources", [])]}}
                    for o in offices],
    }
    try:
        text, by = chat.claude_text("Write the research brief as the JSON object described.",
                                    "RESEARCH DATA (JSON):\n" + json.dumps(data, ensure_ascii=False, separators=(",", ":")),
                                    STRATEGIST)
        res = _parse_json(text)
        ideas = [x for x in (_clean_idea(i) for i in res.get("ideas") or []) if x]
        if not ideas:
            raise ValueError("no ideas in the answer")
        tips = {oid: [str(t)[:300] for t in v][:5] for oid, v in (res.get("office_tips") or {}).items()
                if isinstance(v, list)}
        log("strategist", f"Claude wrote {len(ideas)} idea(s).")
        return {"summary": str(res.get("summary") or "")[:800], "ideas": ideas, "office_tips": tips}, by, ""
    except Exception as err:   # noqa: BLE001 - fixed rules instead
        why = str(err) if isinstance(err, chat.ClaudeCodeError) else f"Claude's answer couldn't be read ({err.__class__.__name__})"
        log("strategist", f"Using built-in rules ({why}).")
        return rule_ideas(an, sources, offices, office_data), "builtin", why


# =========================================================================== the run
def run(store: core.Store, o: dict, focus: str = ""):
    oid = o["id"]
    if RUNNING.get(oid):
        raise ValueError("The Research team is already working on a report.")
    RUNNING[oid] = True
    log = _Log(store, o)
    st, rs = o["rstate"], o["research"]
    try:
        with store.lock:
            st["status"], st["errors"] = "running", []
            st["focus"] = focus
            store.touch()
        topics = [focus] if focus else [t for t in rs["topics"] if t.strip()][:40]
        clip_offices = [c for c in store.data["offices"] if not is_research(c)]
        office_q = [] if focus else [(c["id"], (c.get("niche") or " ".join(re.findall(r"#(\w+)", c.get("hashtags") or "")[:3])
                                                 or c["name"]).strip()) for c in clip_offices]
        office_q = [(k, q) for k, q in office_q if q]
        log("lead", f"New research run{': ' + focus if focus else ''}. {len(topics)} topic(s)"
                    + (f" and {len(office_q)} office niche(s)" if office_q else "") + f", country {rs['country']}.")

        # 1. Shorts Scout
        found, errors = scan_shorts(log, [(t, t) for t in topics] + [("office:" + k, q) for k, q in office_q],
                                    int(rs.get("per_topic") or 20))
        allv = [v for vs in found.values() for v in vs]
        log("yt", f"Found {len(allv)} Shorts from this week.")
        if not allv:
            raise RuntimeError(errors[0] if errors else "YouTube returned no Shorts. Check the internet connection and try again.")
        pick: dict[str, dict] = {}
        for vs in found.values():
            for v in sorted(vs, key=lambda v: -v["views"])[:4]:
                pick[v["id"]] = v
        for v in sorted(allv, key=lambda v: -v["views"])[:40]:
            pick[v["id"]] = v
        n = read_details(log, list(pick.values()))
        for vs in found.values():            # the same video can show up under two topics
            for v in vs:
                if v["id"] in pick and v is not pick[v["id"]]:
                    v.update({k: x for k, x in pick[v["id"]].items() if k != "topic"})
        log("yt", f"Read details of {n} of the strongest Shorts.")

        # 2. TikTok Watcher
        tiktok = tiktok_trends(log, rs["country"])

        # 3. Analyst
        log.busy("analyst", "Scoring topics")
        an = analyse(found, topics, tiktok, st["history"])
        office_data = {}
        for k, _q in office_q:
            vids = sorted(found.get("office:" + k) or [], key=lambda v: -v["vpd"])
            words: dict[str, int] = {}
            for v in vids[:10]:
                for w in set(_words(v["title"])):
                    words[w] = words.get(w, 0) + 1
            office_data[k] = {"shorts": [_short(v) for v in vids[:8]],
                              "words": [w for w, c in sorted(words.items(), key=lambda x: -x[1]) if c > 1][:8]}
        if an["topics"]:
            log("analyst", "Hottest: " + ", ".join(f"{t['name']} {t['score']}" for t in an["topics"][:5]))

        # 4. Source Digger
        dig = [(t["name"], t["name"]) for t in an["topics"][:6]] + [("office:" + k, q) for k, q in office_q]
        sources = dig_sources(log, dig)
        for k, _q in office_q:
            have = {s.lower() for s in next((c.get("sources", []) for c in clip_offices if c["id"] == k), [])}
            office_data[k]["sources"] = [c for c in sources.get("office:" + k, []) if c["ref"].lower() not in have]
        log("digger", f"Found long-form creators for {sum(1 for v in sources.values() if v)} topic(s).")

        # 5. Strategist
        brief, by, why = strategize(log, an, tiktok, sources, [] if focus else clip_offices, office_data, rs["country"])

        # 6. Head of Research files it
        log.busy("lead", "Filing the report")
        offices_out = {}
        for c in clip_offices:
            d = office_data.get(c["id"]) or {}
            offices_out[c["id"]] = {"name": c["name"], "tips": brief["office_tips"].get(c["id"], []),
                                    "shorts": d.get("shorts", [])[:5], "sources": d.get("sources", [])[:5],
                                    "words": d.get("words", [])}
        rep = {"ts": core.now(), "country": rs["country"], "by": by, "why": why,
               "summary": brief["summary"], "ideas": brief["ideas"], "topics": an["topics"],
               "shorts": an["shorts"], "tiktok": tiktok, "offices": offices_out,
               "errors": errors[:10], "sources": {k: v for k, v in sources.items() if not k.startswith("office:")},
               "deep": (report(oid) or {}).get("deep", [])}
        if focus:
            # a one-topic dig is kept next to the daily report, not in place of it
            deep = {"topic": focus, "ts": rep["ts"], "by": by, "why": why, "summary": brief["summary"],
                    "ideas": brief["ideas"], "topics": an["topics"], "sources": rep["sources"]}
            rep = report(oid) or {"ts": 0, "country": rs["country"], "ideas": [], "topics": [], "shorts": [],
                                  "tiktok": tiktok, "offices": {}, "sources": {}, "summary": ""}
            rep["deep"] = [deep] + [d for d in rep.get("deep", []) if d["topic"].lower() != focus.lower()][:4]
        REPORT_DIR.mkdir(parents=True, exist_ok=True)
        tmp = REPORT_DIR / f".{oid}.tmp"
        tmp.write_text(json.dumps(rep, ensure_ascii=False), "utf-8")
        tmp.replace(REPORT_DIR / f"{oid}.json")
        _reports[oid] = rep
        with store.lock:
            if not focus:
                st["history"] = st["history"][-13:] + [{"ts": rep["ts"], "scores": {t["name"]: t["score"] for t in an["topics"]}}]
            if not focus:
                st["last_run"] = rep["ts"]
            st["version"] += 1
            st["status"], st["errors"] = "done", errors[:5] + ([tiktok["note"]] if tiktok.get("note") else [])
            store.touch()
        log("lead", f"Deep dive on “{focus}” ready: {len(brief['ideas'])} idea(s)." if focus else
            f"Report ready: {len(rep['ideas'])} office idea(s)" + (f", tips for {len(offices_out)} office(s)" if offices_out else "") + ".")
    except Exception as err:   # noqa: BLE001 - show it on the Research office
        with store.lock:
            st["status"] = "error"
            st["errors"] = [str(err)[:300]]
            store.touch()
        log("lead", "Problem: " + str(err)[:300])
    finally:
        RUNNING[oid] = False
        for a in AGENTS:
            store.set_rt(oid, a, busy=False, task="", progress=0)
        store.set_rt(oid, "_run", step=None, running=False)


def start_run(store: core.Store, o: dict, focus: str = ""):
    if RUNNING.get(o["id"]):
        raise ValueError("The Research team is already working on a report.")
    threading.Thread(target=run, args=(store, o, focus.strip()[:80]), daemon=True).start()


def scheduler(store: core.Store):
    """Once a day, at the chosen hour (your PC's clock), each Research office runs by itself."""
    def loop():
        while True:
            time.sleep(30)
            today, hour = time.strftime("%Y-%m-%d"), datetime.now().hour
            for o in list(store.data["offices"]):
                if not is_research(o) or not o["research"].get("auto") or RUNNING.get(o["id"]):
                    continue
                st = o["rstate"]
                if hour >= int(o["research"].get("run_hour", 8)) and st.get("last_day") != today:
                    st["last_day"] = today
                    store.touch()
                    start_run(store, o)
    threading.Thread(target=loop, daemon=True).start()


def snapshot_for_chat(o: dict) -> dict:
    """What the office chatbot sees in a Research office."""
    rep = report(o["id"]) or {}
    return {"now": time.strftime("%Y-%m-%d %H:%M"), "office": {"name": o["name"], "kind": "research"},
            "settings": o.get("research"), "last_run": time.strftime("%Y-%m-%d %H:%M", time.localtime(rep["ts"])) if rep.get("ts") else None,
            "status": o["rstate"].get("status"), "errors": o["rstate"].get("errors"),
            "summary": rep.get("summary"), "ideas": rep.get("ideas"),
            "deep_dives": [{k: d.get(k) for k in ("topic", "summary", "ideas")} for d in rep.get("deep", [])],
            "topics": [{k: t.get(k) for k in ("name", "score", "delta", "heat", "eng", "breakouts", "clip_share", "tiktok", "words")}
                       | {"examples": [{k: v.get(k) for k in ("title", "channel", "views", "vpd")} for v in t.get("examples", [])[:3]]}
                       for t in rep.get("topics", [])],
            "tiktok_hashtags": [h.get("name") for h in (rep.get("tiktok") or {}).get("hashtags", [])[:25]],
            "tiktok_songs": [s.get("name") for s in (rep.get("tiktok") or {}).get("songs", [])[:10]],
            "office_tips": {v["name"]: v["tips"] for v in (rep.get("offices") or {}).values()},
            "log": [f"{a}: {t}" for _, a, t in o["rstate"].get("log", [])[-25:]]}
