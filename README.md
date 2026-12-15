# Clip Office

A 3D AI-agent office for clipping YouTube videos into TikTok / YouTube Shorts.
**One office per account.** Each office has a team of six:

| Desk | What it does |
|---|---|
| **Scout** | Give it a `@youtuber`, a channel or video link, or search words. It picks the newest long-form uploads by default (or the ones beating that channel's usual views, in Settings), and skips videos the office already used. |
| **Highlighter** | Finds the best moments with YouTube's "Most replayed" graph, timestamps people mention in comments, and audio spikes. |
| **Splitter** | For offices in **Full episodes in parts** mode: posts the whole video, in order, as parts up to your chosen length (10 min = TikTok app max, 60 min = TikTok Studio web max). Cuts land on pauses in speech; each part gets a "Part 2 of 5" tag and a numbered caption. |
| **Editor** | Renders 1080×1920 shorts: blurred background (or crop / bars), word-by-word subtitles, headline, @handle watermark. |
| **Caption Master** | Writes the TikTok caption, YouTube title and hashtags. Uses the Boss's best hashtags and hook style. |
| **Uploader** | Asks you: **Post now**, **Schedule** or **Skip**. It copies the caption, opens that office's own logged-in TikTok / YouTube Studio, and shows the video file to drag in. |
| **Boss** | Reads your public post stats every 3 hours (no login or API key) and coaches the team: best hashtags, best posting window, momentum, series vs. single clips, and once clips are matched to posts, best clip length, source creator and caption hook. |

No AI service or API key is used. Every decision is rule-based, and the Boss's numbers feed back into the team.

## The office

Each agent has its own glass-walled room off a central corridor, plus a lounge, the Boss's office and a Pipeline room with the live job board.

- **Agents walk.** When work arrives, an agent walks from the lounge to its desk and types; a few seconds after its queue empties it goes back to the lounge. The Uploader stands and waves when videos need your OK.
- **Boss mode.** Press **B** (or the gold button in the panel) to walk the office yourself: **W A S D** to move, **Shift** to run, drag to look, scroll to zoom. Stand at a desk and press **E** to open that agent's terminal: its live work log, current task, queue and failures. **Esc** closes the terminal, then leaves Boss mode. Every agent panel also has a **Terminal** button.
- **Day and night.** *Auto* follows your PC clock (sun up 6 AM to 6 PM), or pin it to *Day* or *Night*. After dark the desk lamps come on.

Layout ideas (rooms per agent, Boss mode, agent terminals) are inspired by [GENERAL009/Agent-Office](https://github.com/GENERAL009/Agent-Office) (MIT). The 3D engine is [three.js](https://threejs.org) (MIT), bundled in `web/vendor/three` so the office works offline.

## Run it

Double-click **`Clip Office.pyw`** (or the desktop shortcut). A small "Clip Office is running" window appears and the office opens in an app window at <http://127.0.0.1:8765/>. Close the small window to stop the agents.

Needs: Windows, Python 3.12, `yt-dlp` and `ffmpeg` (winget), Chrome or Edge, and the
[HighlightClipper](../HighlightClipper) folder beside this one (its `engine.py` does the detection, downloads and rendering).

## Research office

A second kind of office (**+ New office → Office type: Research office**). Its team doesn't make
videos; it studies what's trending and tells you what to build next:

- **Shorts Scout**: YouTube Shorts from this week, most viewed, for every topic on its watch list
  and every clip office's niche, then the details of the strongest ones (upload time, likes,
  comments, channel size).
- **TikTok Watcher**: TikTok Creative Center, TikTok's own public trend charts (hashtags, sounds,
  creators) for the country you pick. No login, so your posting accounts are never touched.
- **Analyst**: scores each topic from 0 to 100: views per day (40%), engagement (20%), small
  channels breaking out (20%), clip channels winning (10%), also trending on TikTok (10%), and
  compares with earlier runs (▲/▼).
- **Source Digger**: the long YouTube videos that did best this month for the top topics, which
  are the creators a new clip office would clip.
- **Strategist**: turns it into office ideas (niche, mode, clip length, hashtags, sources, hook,
  risks) and tips for each clip office. Uses Claude through your Claude plan when Claude Code is
  set up, otherwise fixed rules.
- **Head of Research**: files the report. Each clip office shows its tips under
  "From <Research office>", with **Add as source** buttons.

It runs by itself once a day at the hour you choose (your PC must be on), or press **Run research
now**. Type a topic in the box at the bottom left for a one-topic **deep dive**; it's kept beside
the daily report. **Open this as a new office** on any idea fills in the new-office form for you.

If TikTok's page can't be read (TikTok changes it now and then), the YouTube research still runs
and the report says so. The page it got is saved in `data/research/` so the reader can be fixed.

## This PC (render speed)

Settings → **This PC** applies to every office:

- **Videos processed at once**: how many clips download/render side by side (the Editor runs that many
  workers). 4 suits a 12-core CPU like a Ryzen 9 7900X3D; lower it if the PC feels sluggish.
- **Use graphics card for rendering**: encodes on the GPU (AMD AMF, NVIDIA NVENC or Intel Quick Sync)
  when your ffmpeg supports it, and falls back to the CPU on its own if it doesn't. The line under it
  shows what is actually being used. Needs the latest HighlightClipper.

## End text (call to action)

Settings → *End text* puts a yellow card over the middle of the video for its last 3 seconds, e.g.
**Follow for the next part!** Leave it empty to turn it off. The final part of a series uses *End text
on the last part* instead (default **Follow for more!**), since there's no next part. Needs the latest
HighlightClipper. Clips already rendered keep their old ending: press **Re-render** to add it.

## Cover images

Every video gets a cover image next to it, `… (cover).jpg`: a frame from the clip with a big title
and, for parts, a yellow **PART 2 OF 3** tag. In the Uploader you can see it, change the text (use `|`
for a line break) and press **Update cover**; no re-render needed. In TikTok Studio, click
**Edit cover → Upload** and pick that file. Turn it off with *Make a cover image* in Settings.
Needs the latest HighlightClipper; videos rendered before need a **Re-render** to get a cover.

## Posting parts on a schedule

When a video is split into parts, the Uploader suggests a time for each one so they don't all go out
at once: **Part 1** in the Boss's best posting window, then every later part a set gap after the part
before it (3 hours by default; Settings → *Gap between parts*). If you schedule Part 1 for another
time, or post it now, the later parts follow it. The parts of one video are listed in order.

Put the parts in a playlist so viewers can watch them back to back: on TikTok, Profile → Playlists
(the Create playlist option appears once your account is eligible); on YouTube, Studio → Playlists →
New playlist, then add the Shorts.

## Trash can (frees disk space)

Every video office has a trash can next to the Uploader's desk. Once a clip is posted on **every**
platform you picked for it (skipped ones don't count), its video file moves to the trash can by itself:
when you press **Mark posted**, or when the Boss finds the post on the next stats refresh. Clips
posted before this feature existed get binned within a minute of starting Clip Office.

- Files wait in `Videos\ClipOffice\Trash\<office name>\` and are deleted for good after **3 days**
  (Settings → *Trash keeps files*: right away, 1, 3, 7, 14 or 30 days).
- Click the bin (or *Trash can* in the team list) to see what's in it, **Restore** a file, or
  **Empty trash now**. A restored file is never binned again automatically.
- Turn it off per office with *Move posted videos to the trash can* in Settings.
- Captions, titles and stats stay in the office after the file is gone.

## Where things go

- Rendered shorts: `Videos\ClipOffice\<office name>\` (posted ones move to `Videos\ClipOffice\Trash\`)
- Office data: `data\state.json` (offices, job history, Boss stats). Not committed to git.
- Browser logins: one Chrome/Edge profile per office. Offices imported from Jarvis Agent Office reuse Jarvis's profiles, so existing TikTok logins carry over.

## Notes

- First run imports the accounts from Jarvis Agent Office.
- TikTok's official posting API needs an approved developer app, so uploads are semi-automatic: you press Post in Studio.
- Make sure you have the rights or a fair-use basis for the footage you clip.

### Adding agents

Every work room has two desks. An agent added to `AGENTS` in `web/app.js` takes a free desk in its
`room` (or the first free desk anywhere); unused desks show "Free desk" on screen.

### Ask the office (chatbot)

Click **💬 Ask** to ask about the work: "Did you get all the timestamps in the GTA video?",
"Why did clip 2 fail?", "What's ready to post?". It only reads the office's data; it never changes anything.

It answers with the first of these that works:

1. **Claude through your Claude plan** (Pro/Max): install Claude Code on this PC
   (`irm https://claude.ai/install.ps1 | iex`), run `claude` once and log in. No API credits needed;
   questions count toward your plan's usage limits. Claude Code runs with all tools switched off and
   only sees the office data.
2. **Claude API**: `pip install anthropic` (Python 3.10+) and a key from console.anthropic.com
   (**Claude key** button; saved only in `data/claude_key.txt`). Paid per question.
3. **Built-in helper** (free, offline): the common questions, with fixed rules.

The Highlighter keeps every timestamp viewers wrote in the comments (needs HighlightClipper with
`comment_times`), so the chat can list which were clipped and which weren't.
