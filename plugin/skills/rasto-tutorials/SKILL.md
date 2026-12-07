---
name: rasto-tutorials
description: Make a narrated, YouTube-quality how-to video of a web app with Rasto. You plan the lesson and write the script; Rasto drives the browser, voices the narration and renders the MP4 with zoom, cursor, callouts, captions and chapters. Use when the user asks to "make a tutorial", "make a how-to video", "make a video showing how to…", "record a walkthrough of…", "turn this into a video guide" or to fix or re-render an existing tutorial script. Requires the Rasto app installed (it starts by itself, hidden; nobody needs to open it) and the rasto MCP tools (rasto_tutorial_*).
---

# Rasto tutorials

You are the lesson writer and the reviewer. Rasto is the camera crew: it performs your script in a headless browser,
voices it, and edits the video. The script is a JSON file (`script.json`) that the user reviews as text before
anything is rendered.

Rasto starts by itself: you never need to open it or ask the user to. The first tool that needs it starts it, hidden,
with remote control on (`rasto_status` alone doesn't: `running: false` means the next tool will). If a tool fails
saying Rasto was not found or did not start, tell the user to run `rasto doctor` in a terminal (it also checks Piper
and Chrome), then stop.

## Workflow

1. **Agree the lesson.** Who watches it (a complete beginner? an admin?), the one task they will be able to do at the
   end, and the length (3-5 minutes, 2-4 parts). One task per video.
2. **Get a throwaway copy of the app.** A local or demo instance you may change freely, with a reset you can run
   before every pass (fresh database, seeded demo data). Never record against production or someone's real data, and
   never against an instance the user is working in.
3. **Explore it like the beginner.** Drive it with your own browser tools (Playwright, a browser MCP), take small
   screenshots, and read them. Without browser tools, write a rough script of the first few steps and run
   `rasto_tutorial_check`: it returns a screenshot after every step.
   Note every word on screen the viewer must find, every control that looks like another one, every place you
   hesitated. Those notes become narration.
4. **Write the script.** Call `rasto_tutorial_schema` for the exact format, then write `script.json`. Read
   [references/writing-lessons.md](references/writing-lessons.md) before writing narration, and
   [references/script-format.md](references/script-format.md) for setup, locators and callouts.
5. **Check it twice from fresh.** Reset the app, run `rasto_tutorial_check`, read the step screenshots it returns.
   Fix locators and flow until every step is `ok`, no locator is ambiguous, and every callout target is found exactly
   once. Then reset and check again: a script that only passes once has hidden state.
6. **Show the user the narration** (intro, every step's `say` in order, outro, recap) before rendering. Editing text
   later is cheap (only the voice is redone), but the lesson itself should be agreed first.
7. **Render.** Reset the app, call `rasto_tutorial_render`, poll `rasto_tutorial_status` until it is done.
8. **Review, then run the learner test.** Follow [references/reviewing.md](references/reviewing.md): read frames at
   the key moments with `rasto_frames`, check the plan summary for long pauses, then have a sub-agent that has never
   seen the app complete the task in a fresh instance using only the video's captions and frames. Fix what it trips
   on, check, re-render.
9. **Report** the video path, `.srt`, chapters `.md`, its length, and what the learner test found and what you
   changed.

## Rules

- Concepts in plain words the first time they appear, never before they are on screen.
- Say what to do and why. Name the control exactly as it is labelled.
- Every click the viewer must copy has a callout on that exact element, or is named in the narration.
- No silent gaps: if several clicks happen, each one the viewer must learn gets its own narrated step.
- Setup the viewer doesn't need (accounts, permissions, seed data) happens off camera in `app.setup`.
- Fresh app state before every check and every render.
- Do not edit the app to make the tutorial easier. If a bug blocks the lesson, route around it and tell the user.
- Never put real credentials or personal data in a script: it is committed, voiced and shown.
- You can't lower Rasto's privacy settings (keep secrets, stop blurring, no HUD): Rasto asks the person in a confirm window.
