# script.json: format and the traps in it

`rasto_tutorial_schema` returns the authoritative format with every field and a small complete example. Use that
when this page and the tool disagree. This page explains how to use the fields well.

## Shape

```json
{
  "title": "Your first test run in Rumo",
  "slug": "rumo-first-run",
  "audience": "Testers who have just been given an account. No BDD knowledge needed.",
  "language": "en",
  "eyebrow": "For new Rumo testers",
  "next": "Next: report a bug from a failed test",
  "app": {
    "baseUrl": "http://127.0.0.1:8091",
    "viewport": [1920, 1080],
    "displayHost": "rumo.example.com",
    "setup": [ { "api": { "method": "POST", "path": "/api/setup", "body": { "email": "admin@example.test" } } } ]
  },
  "intro": { "say": "…", "learn": ["…", "…"] },
  "parts": [
    { "title": "Start a run", "steps": [
      { "id": "p2s1", "say": "Open Runs.", "do": [ { "click": "role=link[name=\"Runs\"]" } ] }
    ] }
  ],
  "outro": { "say": "…", "recap": ["…", "…"] }
}
```

- `slug`: lowercase letters, digits and dashes. Step `id`s are unique; the render caches by them, so renumbering
  steps means a new capture (fine, but not free).
- `eyebrow`: the small line above the title on the intro card. `next`: the line on the end card.
- `displayHost`: the host shown in the video's address bar instead of `127.0.0.1:8091`.
- `intro.learn` and `outro.recap`: 3-4 short items each. They appear one by one on the cards.
- A step with no `do` only shows something (usually a callout).

## Actions

| Action | Example | Notes |
|---|---|---|
| `goto` | `{"goto": "/p/demo-shop"}` | Path under `baseUrl`. Prefer clicking through the UI on camera: viewers can't follow a teleport. |
| `click` | `{"click": "role=button[name=\"Sign in\"]"}` | |
| `fill` | `{"fill": "role=textbox[name=\"Name\"]", "text": "Smoke check"}` | Shown as typing (sped up past 1.3 s). |
| `press` | `{"press": "Enter"}` | Shown as a key cap. |
| `hover` | `{"hover": "text=More"}` | |
| `waitFor` | `{"waitFor": "text=3 of 3 done"}` | Ends a step whose action loads or saves something; the edit jumps to the loaded state. |
| `select` | `{"select": "role=combobox[name=\"Person to add\"]", "option": "Sam Rivera (sam@example.test)"}` | Setup only; picks by visible label. |
| `api` | `{"api": {"method": "POST", "path": "/api/users", "body": {…}}}` | Setup; runs through the page's own session (see below). |

## Locators

Playwright selector strings. Every locator must match exactly one element: the check runs in strict mode.

- Prefer what the viewer sees: `role=button[name="Save as Passed"]`, `role=link[name="Runs"]`,
  `role=textbox[name="Email"]`, `role=checkbox[name="Sam Rivera"]`, `text=Pay for an order`.
- `label=…` is **not** a Playwright engine ("Unknown engine label"). Use `role=textbox[name="…"]`; a password input
  has no textbox role, so use `input[type="password"]`.
- In `role=…[name="…"]` the name is an **exact** match. A button whose text ends in a key hint (`Continue: next test
  ↵`, `Start ↵`) needs a regex: `role=button[name=/^Start/]`.
- `text=…` matches substrings and often matches twice (a tag in the sidebar and in the editor). Scope it:
  `.cm-line >> text=@smoke`, or use CSS with `:has-text("…")`.
- Icon buttons usually have an `aria-label` or `title` ("Passed step 1"): find it with an accessibility snapshot,
  not by guessing from the glyph.

## Callouts and zoom

`"callout": {"target": LOC, "text": "short label"}` draws a ring and a label on one element.

- Put it on the **exact element the viewer must use**, not its container. A callout on the clicked element shows
  before the click and ends when the click happens.
- A step with a callout on something it doesn't click should not change the screen; split it into a callout step and
  an action step, or the box ends up somewhere that no longer holds the element.
- The label is 1-4 words. Use it to show a value the viewer must type exactly (`@smoke`), so nobody types "at smoke".
- `zoom`: `"target"` (default when the step clicks or fills; with no action it zooms to the callout), `"out"` (whole
  page), `"none"` (camera stays).

## Setup, off camera

`app.setup` runs before recording and is never shown. Use it for whatever a real viewer would already have: an
account, a role, seed data. End it on the page the video starts from (often the sign-in page).

- `api` actions go through the browser page's own request context, so they share its cookies. A sign-in or setup
  call signs the page in; later calls use that session; `DELETE /api/session` (or the app's sign-out) signs out.
- When an API needs an id you can't know in advance (a user id in a path), do that part through the UI in setup
  (`goto`, `click`, `select`).
- The lesson changes data (it creates a run, saves results), so a second check or render against the same instance
  starts from a different state. Reset the app before every check and every render.

## Timing

Each sentence is voiced separately, and an action lands just after the narration says its verb ("select", "tick",
"type", "press") or the name in its locator. So name the control in the sentence that performs it: "Select Save as
Passed" times the click; "Now save it" times it less exactly. Actions the narration doesn't mention are spread over
the step.
