[Rasto](../README.md) › [Docs](../README.md#docs)

# Guides

A guide is a how-to video you perform yourself: you follow a Markdown list of numbered steps while Rasto
records, with each step on screen. For a narrated video made by an agent, see [AI video tutorials](tutorials.md).

A guide is a Markdown file: the `# ` heading is the title, each `## ` heading starts a part, each numbered line is a
step, and anything under a step (indented sub-steps, bullets, text, code blocks) is shown with it in the step list.

```markdown
# Export a report as CSV

## Find the report
1. Open Reports from the main menu
2. Filter the list by date and pick the report

## Export it
3. Click "Export", then choose CSV
4. Open the downloaded file to check the columns
```

Open it like a `.feature` (or paste it) in **① Cases**. A guide is recorded on its own: queuing one replaces the
queue. The video opens with a 3-second title card, and each part starts with a 3-second card ("Part 1 of 2" and its
heading). The banner shows the step number in a badge and the step, with `Part 2 · 5/7` (or `5/7 · title`) on the
right.

**Done** (the Pass hotkey ⌃⌥1 / Ctrl+Alt+1, or the HUD button) stops the recording on the last step; there is no Fail
or Blocked. It is saved as `<seq>_<title>.mp4` with its `.json` step log and a `.md` of chapters (the parts as
headings, each step with the time it first appears), ready to paste as video chapters. A guide gets no clips. History
marks it with a **GUIDE** pill and has a Guides filter.

From a script: `rasto-remote record guide.md --window <title>` (see [Remote control](remote-control.md)), then
`rasto-remote done` to end it; `status` says which guide card is on screen (`card`), so a script can wait for it
before acting.
