# Clip Office

A 3D AI-agent office for clipping YouTube videos into TikTok / YouTube Shorts.
**One office per account.** Each office has a team of six:

| Desk | What it does |
|---|---|
| **Scout** | Give it a `@youtuber`, a channel or video link, or search words. It picks the uploads getting more views than that channel usually gets, and skips long-form videos the office already used. |
| **Highlighter** | Finds the best moments with YouTube's "Most replayed" graph, timestamps people mention in comments, and audio spikes. |
| **Editor** | Renders 1080×1920 shorts: blurred background (or crop / bars), word-by-word subtitles, headline, @handle watermark. |
| **Caption Master** | Writes the TikTok caption, YouTube title and hashtags. Uses the Boss's best hashtags and hook style. |
| **Uploader** | Asks you: **Post now**, **Schedule** or **Skip**. It copies the caption, opens that office's own logged-in TikTok / YouTube Studio, and shows the video file to drag in. |
| **Boss** | Reads your public post stats every 3 hours (no login or API key) and coaches the team: best hashtags, best posting window, momentum, series vs. single clips, and once clips are matched to posts, best clip length, source creator and caption hook. |

No AI service or API key is used. Every decision is rule-based, and the Boss's numbers feed back into the team.

## Run it

Double-click **`Clip Office.pyw`** (or the desktop shortcut). A small "Clip Office is running" window appears and the office opens in an app window at <http://127.0.0.1:8765/>. Close the small window to stop the agents.

Needs: Windows, Python 3.12, `yt-dlp` and `ffmpeg` (winget), Chrome or Edge, and the
[HighlightClipper](../HighlightClipper) folder beside this one (its `engine.py` does the detection, downloads and rendering).

## Where things go

- Rendered shorts: `Videos\ClipOffice\<office name>\`
- Office data: `data\state.json` (offices, job history, Boss stats). Not committed to git.
- Browser logins: one Chrome/Edge profile per office. Offices imported from Jarvis Agent Office reuse Jarvis's profiles, so existing TikTok logins carry over.

## Notes

- First run imports the accounts from Jarvis Agent Office.
- TikTok's official posting API needs an approved developer app, so uploads are semi-automatic: you press Post in Studio.
- Make sure you have the rights or a fair-use basis for the footage you clip.
