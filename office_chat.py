"""The office chatbot: answers questions about what the team did, from the office's own data.

Two brains:
  * Claude (when the `anthropic` package is installed and a Claude Console sign-in or API key
    is available): understands any question, reads a compact snapshot of the office.
  * Built-in (always there, free, offline): answers the common questions with fixed rules.
If Claude isn't set up, or a call fails, the built-in brain answers instead.

The chatbot only reads. It never changes jobs, settings or files.
"""
from __future__ import annotations

import json
import re
import time

import office_core as core

MODEL = "claude-opus-5-5"
KEY_FILE = core.DATA_DIR / "claude_key.txt"     # data/ is git-ignored; the key never goes to the page

SYSTEM = """You are the front-desk assistant of Clip Office, a local app on the owner's PC where a \
team of agents turns YouTube videos into TikTok and YouTube Shorts uploads. The owner (the Boss) asks \
you about the work. Answer from the OFFICE DATA in each message: it is the live state, read just now.

How the team works:
- Scout finds source videos (from @handles, channel links, video links or search words). In "latest" \
mode it takes the newest uploads; in "top" mode the ones beating the channel's usual views. It skips \
videos the office already used, Shorts, live streams, and videos under 90 s or over 4 h.
- Highlighter (highlights mode) scores every second of the video from up to three signals: YouTube's \
"Most replayed" graph, timestamps viewers wrote in comments (it reads up to about 400 comments), and \
audio loudness spikes (only when there is no Most replayed graph). It keeps the top N moments, where N \
is the office's "clips per video" setting, each between the min and max clip length. Its notes say \
which signals were available and how many comment timestamps it found. Timestamps beyond the top N \
are not clipped.
- Splitter (parts mode) cuts the whole video, in order, into parts no longer than the part length, \
cutting at pauses in speech when the video has captions.
- Editor downloads each clip or part and renders a 1080x1920 video with subtitles, headline and \
watermark per the settings. Caption Master writes the TikTok caption, YouTube title and hashtags.
- Uploader waits for the Boss: "Post now" or "Schedule" opens the office's own logged-in browser on \
TikTok Studio / YouTube Studio; the Boss uploads by hand, then confirms. The Boss agent reads public \
view counts and gives coaching notes.
- Job stages: scout, highlights or split, edit, caption, upload (waiting for the Boss), live. \
Status: queued, working, done, waiting, error.

How to answer:
- Be short and direct, like a teammate on chat: a few sentences or a short list. Use the video titles, \
clip numbers and times (m:ss) from the data.
- Say exactly what the data shows. If the data doesn't hold the answer (for example the list of every \
comment timestamp, which isn't stored), say so plainly and say what you can tell instead.
- When something failed, quote the error and say what the owner can do in the app (Retry, Re-render, \
Settings, Send Scout, and so on).
- You can't change anything yourself. If the owner asks you to, tell them which button does it."""


# --------------------------------------------------------------------------- the API key
def saved_key() -> str:
    try:
        return KEY_FILE.read_text("utf-8").strip()
    except OSError:
        return ""


def save_key(key: str):
    key = key.strip()
    if not key:
        KEY_FILE.unlink(missing_ok=True)
        return
    if not re.fullmatch(r"sk-ant-[A-Za-z0-9_\-]{20,}", key):
        raise ValueError("That doesn't look like an Anthropic API key (it starts with sk-ant-).")
    core.DATA_DIR.mkdir(exist_ok=True)
    KEY_FILE.write_text(key, "utf-8")


def sdk_installed() -> bool:
    try:
        import anthropic  # noqa: F401
        return True
    except ImportError:
        return False


def status() -> dict:
    return {"sdk": sdk_installed(), "key": bool(saved_key())}


# --------------------------------------------------------------------------- office snapshot
def _t(x) -> str:
    try:
        return core.engine.fmt_time(float(x))
    except (TypeError, ValueError):
        return "?"


def office_snapshot(store: core.Store, office: dict) -> dict:
    """Everything the chatbot may need, kept compact (recent jobs, short logs)."""
    oid = office["id"]
    with store.lock:
        jobs = [j for j in store.data["jobs"] if j["office"] == oid][-60:]
        rt = json.loads(json.dumps(store.runtime.get(oid, {})))
        jobs = json.loads(json.dumps(jobs))
    out_jobs = []
    for j in jobs:
        e = {"id": j["id"][-6:], "kind": j.get("kind"), "stage": j.get("stage"), "status": j.get("status")}
        if j.get("kind") == "scout":
            e.update(source=j.get("source"), found=j.get("found"), auto=bool(j.get("auto")))
        else:
            e["title"] = j.get("title")
            if j.get("kind") == "source":
                e.update(creator=j.get("creator"), length=_t(j.get("duration")), views=j.get("views"),
                         why_picked=j.get("why"), mode=j.get("mode"), notes=j.get("notes"),
                         clips_made=j.get("clips"))
            else:
                e.update(number=j.get("clip_no"), of_parts=j.get("part_of"),
                         time=f"{_t(j.get('start'))}-{_t(j.get('end'))}",
                         seconds=round(float(j.get("end", 0)) - float(j.get("start", 0))),
                         reasons=j.get("reasons"), file=(j.get("file") or "").split("\\")[-1].split("/")[-1] or None,
                         caption_tt=j.get("caption_tt"),
                         platforms={k: v.get("state") for k, v in (j.get("platforms") or {}).items()} or None)
        if j.get("error"):
            e["error"] = j["error"]
        e["log"] = [f"{a}: {t}" for _, a, t in (j.get("log") or [])[-4:]]
        out_jobs.append({k: v for k, v in e.items() if v not in (None, [], "")})
    b = office.get("boss") or {}
    return {
        "now": time.strftime("%Y-%m-%d %H:%M"),
        "office": {k: office.get(k) for k in ("name", "tiktok", "youtube", "niche", "hashtags", "sources", "notes")},
        "settings": office.get("settings"),
        "agents_now": {a: {"busy": r.get("busy"), "task": r.get("task")} for a, r in rt.items()},
        "boss": {"stats": b.get("stats"), "coaching_notes": [i.get("text") for i in b.get("insights") or []][:8],
                 "top_tags": b.get("top_tags"), "best_hook_styles": b.get("hook_rank"), "errors": b.get("errors")},
        "jobs_oldest_first": out_jobs,
    }


# --------------------------------------------------------------------------- Claude
def _history_text(history: list) -> str:
    lines = []
    for h in history[-6:]:
        if isinstance(h, dict) and h.get("q") and h.get("a"):
            lines.append(f"Boss: {str(h['q'])[:500]}\nYou: {str(h['a'])[:1500]}")
    return "\n\n".join(lines)


def ask_claude(question: str, history: list, snap: dict) -> str:
    import anthropic

    key = saved_key()
    # No key saved in the app: the SDK uses ANTHROPIC_API_KEY or an `ant auth login` sign-in.
    client = anthropic.Anthropic(api_key=key) if key else anthropic.Anthropic()
    prior = _history_text(history)
    text = ("OFFICE DATA (JSON):\n" + json.dumps(snap, ensure_ascii=False, separators=(",", ":"))
            + (f"\n\nEARLIER IN THIS CHAT:\n{prior}" if prior else "")
            + f"\n\nQUESTION FROM THE BOSS:\n{question}")
    resp = client.beta.messages.create(
        model=MODEL,
        max_tokens=16000,
        system=[{"type": "text", "text": SYSTEM, "cache_control": {"type": "ephemeral"}}],
        output_config={"effort": "low"},          # chat about known data: low effort is plenty
        betas=["server-side-fallback-2026-07-01"],
        fallbacks="default",                      # if a safety filter declines, another model answers
        messages=[{"role": "user", "content": text}],
    )
    if resp.stop_reason == "refusal":
        return "I can't answer that one. Try asking it another way."
    answer = "".join(b.text for b in resp.content if b.type == "text").strip()
    if resp.stop_reason == "max_tokens":
        answer += " …(cut off)"
    return answer or "I couldn't put an answer together. Try asking again."


# --------------------------------------------------------------------------- built-in brain
def _pick_source(question: str, sources: list[dict]) -> dict | None:
    """The source video the question is about: one whose title words appear in it, else the latest."""
    q = set(re.findall(r"[a-z0-9]{3,}", question.lower()))
    best, score = None, 0
    for s in sources:
        words = set(re.findall(r"[a-z0-9]{3,}", (s.get("title") or "").lower()))
        n = len(q & words)
        if n > score:
            best, score = s, n
    return best if score >= 2 else (sources[-1] if sources else None)


def rule_answer(question: str, store: core.Store, office: dict) -> str:
    q = question.lower()
    oid, s = office["id"], office["settings"]
    jobs = store.jobs(oid)
    sources = [j for j in jobs if j.get("kind") == "source"]
    clips = [j for j in jobs if j.get("kind") == "clip"]
    has = lambda *ws: any(w in q for w in ws)

    if has("error", "fail", "wrong", "broke", "problem", "stuck"):
        bad = [j for j in jobs if j.get("status") == "error"]
        if not bad:
            return "Nothing has failed. All jobs are fine."
        return "These failed:\n" + "\n".join(
            f"• {core.tidy_title(j.get('title') or j.get('source') or '', 50)} at {j.get('stage')}: {j.get('error')}"
            for j in bad[-8:]) + "\nOpen the job's agent and press Retry once the cause is fixed."

    if has("timestamp", "moment", "highlight", "clip", "part", "split", "why"):
        src = _pick_source(question, sources)
        if not src:
            return "No source videos yet. Give the Scout a @youtuber or a video link first."
        kids = sorted([c for c in clips if c.get("parent") == src["id"]], key=lambda c: c.get("clip_no") or 0)
        lines = [f"“{core.tidy_title(src.get('title', ''), 60)}”" + (f" ({_t(src['duration'])})." if src.get("duration") else ".")]
        if src.get("status") in ("queued", "working"):
            lines.append("The team is still working on it.")
        if src.get("error"):
            lines.append(f"It failed: {src['error']}")
        lines += [n for n in (src.get("notes") or [])]
        if src.get("mode") == "parts":
            lines.append(f"Split into {len(kids)} part(s), each at most {_t(s.get('part_len', 600))}:")
        elif kids:
            lines.append(f"Kept the top {len(kids)} moment(s) (your setting: {s.get('clips_per_video')} per video, "
                         f"{s.get('min_len')}-{s.get('max_len')} s each). Comment timestamps beyond those weren't clipped:")
        for c in kids:
            name = f"Part {c['clip_no']}/{c['part_of']}" if c.get("part_of") else f"Clip {c.get('clip_no')}"
            why = ", ".join(c.get("reasons") or [])
            lines.append(f"• {name}: {_t(c.get('start'))}-{_t(c.get('end'))}" + (f" ({why})" if why else ""))
        return "\n".join(lines)

    if has("ready", "post", "upload", "schedule"):
        waiting = [j for j in clips if j.get("stage") == "upload" and j.get("status") == "waiting"]
        handed = [j for j in clips if any(p.get("state") in ("handed_off", "scheduled")
                                          for p in (j.get("platforms") or {}).values())]
        return (f"{len(waiting)} video(s) are ready for you to post or schedule, and {len(handed)} were handed "
                "to Studio and need confirming. Open the Uploader to see them.")

    if has("view", "stat", "perform", "doing well", "analytics", "boss"):
        st = (office.get("boss") or {}).get("stats") or {}
        if not st.get("posts"):
            return "No stats yet. Open the Boss and press Refresh stats."
        notes = [i.get("text") for i in (office.get("boss") or {}).get("insights") or []][:3]
        return (f"{st.get('posts')} posts tracked, {st.get('avg')} average views, median {st.get('median')}."
                + ("\n" + "\n".join("• " + n for n in notes) if notes else ""))

    if has("doing", "working", "status", "busy", "now", "everyone", "team"):
        rt = store.runtime.get(oid, {})
        busy = [f"• {a.title()}: {r.get('task')}" for a, r in rt.items() if r.get("busy")]
        return ("Right now:\n" + "\n".join(busy)) if busy else "Everyone is idle. Send the Scout to start new work."

    return ("I'm the free built-in helper, so I only understand a few kinds of question:\n"
            "• “Did you get all the timestamps in <video>?” / “Why these clips?”\n"
            "• “What failed?”  • “What's ready to post?”  • “How are my views?”  • “What is everyone doing?”\n"
            "Add a Claude key (the key button above) and I can answer anything about the office.")


# --------------------------------------------------------------------------- entry point
def answer(store: core.Store, office: dict, question: str, history: list) -> dict:
    question = question.strip()[:2000]
    if not question:
        raise ValueError("Type a question first.")
    if sdk_installed():
        try:
            return {"answer": ask_claude(question, history, office_snapshot(store, office)), "by": "claude"}
        except Exception as err:   # noqa: BLE001 - any setup/API problem: fall back, and say why
            import anthropic
            if isinstance(err, anthropic.AuthenticationError):
                why = "the Claude key was rejected"
            elif isinstance(err, anthropic.RateLimitError):
                why = "Claude is busy (rate limit)"
            elif isinstance(err, anthropic.APIConnectionError):
                why = "Claude couldn't be reached (internet?)"
            elif isinstance(err, anthropic.APIStatusError):
                why = f"Claude returned an error ({err.status_code})"
            elif "api_key" in str(err).lower() or "auth" in str(err).lower():
                why = "no Claude key is set"
            else:
                why = f"Claude didn't work ({err.__class__.__name__})"
            return {"answer": rule_answer(question, store, office), "by": "builtin", "why": why}
    return {"answer": rule_answer(question, store, office), "by": "builtin",
            "why": "the Claude package isn't installed (run: pip install anthropic)"}
