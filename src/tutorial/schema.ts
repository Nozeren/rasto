/**
 * The script.json format, as an agent needs it to write one: every field, what the engine does with it, and one small
 * complete example. Served by GET /tutorial/schema (rasto_tutorial_schema). Keep it in step with script.ts, plan.ts and
 * capture.ts; the example must pass loadScript.
 */
import type { Script } from './script';

export const FORMAT = `# Tutorial script (script.json)

One JSON file describes a narrated tutorial video of a web app: what the narrator says and what the browser does.
Rasto drives a headless Chrome through it (capture), speaks the narration with a local voice (voice), and edits the
video: camera moves, cursor, clicks, captions, callouts, cards and chapters (compose). You write words and actions;
timing is derived from the narration.

## Top level
- title (string, required): the video's title, on the intro, recap and end cards.
- slug (string, required): lowercase letters, digits and dashes; names the output files.
- audience (string, optional): who it is for. Not shown; for the writer and reviewers.
- language (string, optional): browser locale, e.g. "en".
- eyebrow (string, optional): short line above the title on the intro card. Default "Tutorial". Keep it under ~30 characters.
- next (string, optional): what to watch next, shown on the end card ("Next: report a bug from a failed test").
- app (object, required):
  - baseUrl (string, required): where the app runs. rasto_tutorial_check/render take baseUrl to override it.
  - viewport ([width, height], required): the browser size in CSS pixels. Use [1920, 1080].
  - setup (Action[], optional): done off camera before the first step (create users, sign out, open the start page).
    Usually api calls; they share the browser's cookies.
  - displayHost (string, optional): the host shown in the video's address bar instead of the real one (a local
    127.0.0.1:8092 looks unfinished), e.g. "app.example.com". Long ids in paths are shortened.
- intro (required): { say: string, learn: string[] }. The intro card: say is spoken; each learn item appears as it is
  spoken, under "What you'll learn". 2-4 short items.
- parts (Part[], required): chapters. Each part gets a card ("Part 2 of 4") and a chapter in the video.
- outro (required): { say: string, recap: string[] }. The recap card, then a 5 s end card with \`next\`.

## Part
- title (string): the chapter title.
- steps (Step[]).

## Step
- id (string, unique): e.g. "p2s3". Used in the plan, in rasto_tutorial_status and rasto_frames.
- say (string): the narration while the step plays. One to three short sentences. Name the element the action uses
  ("Click Save") or the verb (click, select, tick, type, press): the action is timed to that word.
- do (Action[], optional): what the browser does, in order. Leave it out for a step that only shows something.
- callout (optional): { target: Locator, text: string }. Outlines one element with a short label (1-3 words). The
  target must be exactly one visible element before or after the step's actions (rasto_tutorial_check verifies it).
  Put it on the element the step clicks or fills: it shows until the click. A step with a callout and no actions
  zooms to the callout.
- zoom (optional): "target" (default behaviour: frame what the step uses), "out" (frame the whole page content),
  "none" (leave the camera where it is).

## Action (one key each)
- { "goto": "/path" }: open a page (relative to baseUrl).
- { "click": Locator }
- { "fill": Locator, "text": "..." }: shown as typing (long text is sped up with a "Sped up" chip).
- { "press": "Enter" }: a key, shown as a key cap.
- { "hover": Locator }
- { "waitFor": Locator }: wait until it is visible. After an action, the video cuts straight to this loaded state.
- { "select": Locator, "option": "visible label" }: pick a <select> option (best in setup).
- { "api": { "method": "POST", "path": "/api/...", "body": {...} } }: an HTTP call with the browser's cookies;
  a 5xx answer stops the run, a 4xx (already done) does not.

## Locator
A Playwright selector string. Prefer roles with exact names: role=button[name="Save"], role=textbox[name="Email"],
role=link[name="Runs"], role=tab[name="Members"]. A regex name matches part of the name: role=button[name=/^Start/].
Also text=New run, #id, css=.class. When a locator matches several elements the first is used (check warns).

## Trust
A script drives a real browser against the app it names, so Rasto limits what it can reach: app.baseUrl (and a
baseUrl override) must be http or https; goto and api must stay on that origin (paths, or URLs with the same scheme,
host and port); step ids use letters, digits, "-" and "_"; a voice is the name of a model in the Piper voices
folder, never a path. api requests don't follow redirects. A goto or click that ends on another site (a redirect, an
external link) is noticed after that action and stops the job, so the page has already loaded there by then: clicks
can still leave the app. Locators and typed text run in the app's page like a user's clicks would. Only render
scripts you would let click through your app.

## Rules that make a good video
- Render from a fresh app instance: the capture changes data (sign-ins, created records), and so does the check.
- 3-5 minutes; short sentences; each concept explained the first time it appears.
- Every step that changes the screen should say what the viewer will see.
`;

export const EXAMPLE: Script = {
  title: 'Add a task',
  slug: 'add-a-task',
  audience: 'New users of the to-do app',
  language: 'en',
  eyebrow: 'Getting started',
  next: 'Next: share a list',
  app: {
    baseUrl: 'http://127.0.0.1:3000',
    viewport: [1920, 1080],
    displayHost: 'todo.example.com',
    setup: [{ api: { method: 'POST', path: '/api/reset' } }, { goto: '/' }],
  },
  intro: { say: 'In one minute you will add a task and mark it done.', learn: ['Add a task', 'Mark it done'] },
  parts: [
    {
      title: 'Add a task',
      steps: [
        { id: 'p1s1', say: 'This is your list. It is empty for now.', do: [], zoom: 'out' },
        {
          id: 'p1s2',
          say: 'Type what you need to do in the New task box, and press Enter.',
          do: [{ fill: 'role=textbox[name="New task"]', text: 'Buy milk' }, { press: 'Enter' }, { waitFor: 'text=Buy milk' }],
          callout: { target: 'role=textbox[name="New task"]', text: 'New task' },
        },
      ],
    },
    {
      title: 'Finish it',
      steps: [{ id: 'p2s1', say: 'When it is done, tick it.', do: [{ click: 'role=checkbox[name="Buy milk"]' }] }],
    },
  ],
  outro: { say: 'You added a task and ticked it off.', recap: ['Enter adds a task', 'Tick it when done'] },
};
