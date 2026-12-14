"""The office chatbot: answers questions about what the team did, from the office's own data.

Three brains, tried in this order:
  * Claude Code (when installed and logged in on this PC): Claude through the owner's own
    Pro/Max subscription, so no API credits. Runs `claude -p` with every tool switched off.
  * Claude API (when the `anthropic` package is installed and a key or Console sign-in exists).
  * Built-in (always there, free, offline): answers the common questions with fixed rules.
If one isn't set up, or a call fails, the next answers instead.

The chatbot only reads. It never changes jobs, settings or files.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import time
from pathlib import Path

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
which signals were available and how many comment timestamps it found; comment_timestamps lists each \
timestamp viewers wrote as "m:ss xN" (N = how many comments). Compare them with the clips' times to say \
which were clipped. Timestamps beyond the top N moments are not clipped.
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


def claude_code_exe() -> str | None:
    """The Claude Code CLI. A windowless app may not have the user's full PATH, so also look
    where the native Windows installer puts it."""
    exe = shutil.which("claude")
    if exe:
        return exe
    home = Path(os.environ.get("USERPROFILE") or Path.home())
    for p in (home / ".local" / "bin" / "claude.exe", home / ".local" / "bin" / "claude",
              Path(os.environ.get("APPDATA", "")) / "npm" / "claude.cmd"):
        if p.is_file():
            return str(p)
    return None


def status() -> dict:
    return {"cc": bool(claude_code_exe()), "sdk": sdk_installed(), "key": bool(saved_key())}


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
                         clips_made=j.get("clips"),
                         comment_timestamps=_mentions_text(j) or None)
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
        "research_tips": _research_tips(store, office),
    }


def _research_tips(store: core.Store, office: dict):
    import office_research as research
    t = research.tips_for_all(store).get(office["id"])
    return {"from": t["from"], "tips": t["tips"], "suggested_sources": [c["name"] + " " + c["ref"] for c in t["sources"]]} if t else None


def _mentions_text(src: dict, limit: int = 80) -> str:
    """'1:13 x5, 4:02 x1, ...' by time; the most-mentioned ones when there are many."""
    ct = src.get("comment_times") or []
    if len(ct) > limit:
        ct = sorted(sorted(ct, key=lambda x: -x[1])[:limit])
    return ", ".join(f"{_t(t)} x{n}" for t, n in ct)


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


# --------------------------------------------------------------------------- Claude Code (Pro login)
CC_DIR = core.DATA_DIR / "chat_workdir"     # an empty folder: nothing for Claude Code to read


class ClaudeCodeError(RuntimeError):
    pass


def ask_claude_code(question: str, history: list, snap: dict) -> str:
    prior = _history_text(history)
    data = ("OFFICE DATA (JSON):\n" + json.dumps(snap, ensure_ascii=False, separators=(",", ":"))
            + (f"\n\nEARLIER IN THIS CHAT:\n{prior}" if prior else ""))
    prompt = ("Answer the Boss's question below using only the office data given on stdin. "
              "Reply in plain text, no markdown headings.\n\nQUESTION FROM THE BOSS:\n" + question)
    return run_claude_code(prompt, data, SYSTEM)


def run_claude_code(prompt: str, data: str, system: str, timeout: int = 240) -> str:
    """One `claude -p` call on the owner's Claude plan, every tool off. `data` goes in on stdin."""
    exe = claude_code_exe()
    if not exe:
        raise ClaudeCodeError("Claude Code isn't installed")
    CC_DIR.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ)
    # an API key in the environment would bill the API instead of the Pro/Max subscription
    env.pop("ANTHROPIC_API_KEY", None)
    env.pop("ANTHROPIC_AUTH_TOKEN", None)
    full = [exe, "-p", prompt, "--output-format", "json",
            "--tools", "",                         # no file, shell or web access: answer from the data only
            "--disallowedTools", "mcp__*",
            "--strict-mcp-config", "--setting-sources", "user",
            "--permission-prompts", "none", "--no-session-persistence",
            "--append-system-prompt", system]
    basic = [exe, "-p", prompt, "--output-format", "json", "--tools", "", "--append-system-prompt", system]
    flags = 0x08000000 if os.name == "nt" else 0   # no console window flashing up
    for args in (full, basic):                     # older Claude Code versions lack some flags
        try:
            r = subprocess.run(args, input=data, capture_output=True, text=True, encoding="utf-8",
                               errors="replace", cwd=str(CC_DIR), env=env, timeout=timeout, creationflags=flags)
        except subprocess.TimeoutExpired:
            raise ClaudeCodeError("Claude Code took too long")
        out = (r.stdout or "").strip()
        try:
            res = json.loads(out.splitlines()[-1]) if out else {}
        except ValueError:
            res = {}
        if r.returncode == 0 and res.get("result") and not res.get("is_error"):
            return str(res["result"]).strip()
        err = (res.get("result") or r.stderr or out or "no answer").strip()
        if args is full and re.search(r"unknown option|unrecognized|invalid option", err, re.I):
            continue
        low = err.lower()
        if "log in" in low or "login" in low or "auth" in low:
            raise ClaudeCodeError("Claude Code isn't logged in (open PowerShell, run: claude, and log in)")
        if "limit" in low:
            raise ClaudeCodeError("your Claude usage limit is reached for now")
        raise ClaudeCodeError("Claude Code: " + err[:160])
    raise ClaudeCodeError("Claude Code didn't answer")


def claude_text(prompt: str, data: str, system: str, effort: str = "medium") -> tuple[str, str]:
    """Ask Claude: Claude Code (Pro plan) first, then the API if a key is saved.
    Returns (text, "claude-code" | "claude"); raises ClaudeCodeError with the reason if neither works."""
    why = "Claude Code isn't installed on this PC"
    if claude_code_exe():
        try:
            return run_claude_code(prompt, data, system, timeout=420), "claude-code"
        except ClaudeCodeError as err:
            why = str(err)
    if sdk_installed() and saved_key():
        import anthropic
        try:
            client = anthropic.Anthropic(api_key=saved_key())
            with client.beta.messages.stream(
                model=MODEL, max_tokens=32000,
                system=[{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}],
                output_config={"effort": effort},
                betas=["server-side-fallback-2026-07-01"], fallbacks="default",
                messages=[{"role": "user", "content": data + "\n\n" + prompt}],
            ) as stream:
                resp = stream.get_final_message()
            if resp.stop_reason != "refusal":
                text = "".join(b.text for b in resp.content if b.type == "text").strip()
                if text:
                    return text, "claude"
            why = "Claude declined"
        except Exception as err:   # noqa: BLE001 - caller falls back to built-in rules
            why = f"Claude API failed ({err.__class__.__name__})"
    raise ClaudeCodeError(why)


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

    if has("research", "trend", "tips", "idea"):
        rt = _research_tips(store, office)
        if rt:
            return (f"From {rt['from']}:\n" + "\n".join("• " + t for t in rt["tips"])
                    + ("\nSuggested sources: " + ", ".join(rt["suggested_sources"]) if rt["suggested_sources"] else ""))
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
        ct = src.get("comment_times")
        if ct:
            def clipped(t):
                return next((c for c in kids if float(c.get("start", 0)) <= t <= float(c.get("end", 0))), None)
            inside = [(t, n) for t, n in ct if clipped(t)]
            outside = [(t, n) for t, n in ct if not clipped(t)]
            lines.append(f"Viewers mentioned {len(ct)} different timestamp(s) in the comments. "
                         f"{len(inside)} fall inside a clip" + (":" if inside else "."))
            lines += [f"  ✓ {_t(t)} ({n} comment{'s' if n > 1 else ''})" for t, n in inside[:15]]
            if outside:
                top = sorted(outside, key=lambda x: -x[1])[:10]
                lines.append(f"Not clipped ({len(outside)}), most mentioned first:")
                lines += [f"  · {_t(t)} ({n} comment{'s' if n > 1 else ''})" for t, n in top]
        elif src.get("mode") != "parts" and src.get("status") == "done":
            lines.append("(This video was analysed before the app kept the full timestamp list.)")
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
            "Install Claude Code and log in with your Claude plan, and I can answer anything about the office.")


# --------------------------------------------------------------------------- Research office
RESEARCH_SYSTEM = """You are the front desk of the Research office in Clip Office, a local app where \
teams of agents turn YouTube videos into TikTok and Shorts uploads (one office per account). The Research \
team studies what is trending on YouTube Shorts and TikTok and suggests new offices and tips for existing \
ones. Answer the owner's questions from the RESEARCH DATA given: the latest report and the team's log. \
vpd = views per day; eng = (likes+comments)/views; breakouts = channels under 100k subscribers with 300k+ \
views; clip_share = share of top Shorts from clip/highlight channels. Be concrete and use the numbers. Say \
so when the data doesn't cover something. Plain text, short paragraphs or simple lists, no headings."""


def research_answer(office: dict, question: str, history: list) -> dict:
    import office_research as research
    snap = research.snapshot_for_chat(office)
    prior = _history_text(history)
    data = ("RESEARCH DATA (JSON):\n" + json.dumps(snap, ensure_ascii=False, separators=(",", ":"))
            + (f"\n\nEARLIER IN THIS CHAT:\n{prior}" if prior else ""))
    try:
        text, by = claude_text("Answer this question from the owner:\n" + question, data, RESEARCH_SYSTEM, effort="low")
        return {"answer": text, "by": by}
    except ClaudeCodeError as err:
        why = str(err)
    if not snap.get("ideas"):
        a = "No report yet. Press “Run research now” and ask me again when it's done."
    else:
        a = (snap.get("summary") or "") + "\n\nTop ideas:\n" + "\n".join(
            f"• {i['name']} ({i['score']}): {i['why']}" for i in snap["ideas"][:5])
        hot = [t for t in snap.get("topics", [])[:5]]
        if hot:
            a += "\n\nHottest topics: " + ", ".join(f"{t['name']} {t['score']}" for t in hot) + "."
    return {"answer": a, "by": "builtin", "why": why}


# --------------------------------------------------------------------------- entry point
def answer(store: core.Store, office: dict, question: str, history: list) -> dict:
    question = question.strip()[:2000]
    if not question:
        raise ValueError("Type a question first.")
    if office.get("kind") == "research":
        return research_answer(office, question, history)
    cc_why = None
    if claude_code_exe():
        try:
            return {"answer": ask_claude_code(question, history, office_snapshot(store, office)), "by": "claude-code"}
        except Exception as err:   # noqa: BLE001 - fall through to the next brain, and say why
            cc_why = str(err) if isinstance(err, ClaudeCodeError) else f"Claude Code failed ({err.__class__.__name__})"
            if not (sdk_installed() and saved_key()):
                return {"answer": rule_answer(question, store, office), "by": "builtin", "why": cc_why}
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
            "why": cc_why or "Claude Code isn't installed on this PC"}
