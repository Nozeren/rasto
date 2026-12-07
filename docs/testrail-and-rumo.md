[Rasto](../README.md) › [Docs](../README.md#docs)

# TestRail and Rumo

Both are optional. Without them, cases come from `.feature` files or pasted steps, and results stay in the files Rasto
saves.

- [Recipe: record several cases and post them to TestRail](#recipe-record-several-cases-and-post-them-to-testrail)
- [TestRail access](#testrail-access)
- [Loading cases from TestRail](#loading-cases-from-testrail)
- [Posting results to TestRail](#posting-results-to-testrail)
- [Rumo](#rumo)

## Recipe: record several cases and post them to TestRail

Before you start, you need:

- a TestRail **API key**: in TestRail, your name (top right) → **My Settings** → **API Keys** → **Add Key**. If that tab
  is missing, an administrator must turn on the API (Administration → Site Settings → API → **Enable API**);
- a **run** in TestRail with the cases in it, and a role that may **add results** to it (testers usually can). Its id
  is the `R` number TestRail shows next to the run's name (`R100`); it is also the number at the end of the run's
  address (`…/index.php?/runs/view/100`);
- cases with their steps written in TestRail: Gherkin lines (Given / When / Then) in the Steps field, or one step per
  row in the **Test Case (Steps)** template. A case with neither loads without steps.

Then:

1. In Rasto, **⚙ Settings → TestRail**: the URL (`https://example.testrail.io`), your user (email) and the API key.
   **Test connection**, then **Save**.
2. In **① Cases**, type the run (`R100`) and press Enter. Its tests are listed with their status.
3. Click the first test you want, check its steps, and **+ Add to queue**. Repeat for each test. The queue on the
   right is the recording order (↑ ↓ to move, ✕ to remove).
4. **Next**: pick what to record in **②**. In **③ Save to**, the **TestRail run** is already filled in (`R100`).
   **● Start recording**.
5. Step through each case and close it with **Pass**, **Fail** or **Blocked**. The next case starts by itself, and
   the recording stops after the last one.
6. Once the video is saved, the Done screen posts each case's result and says how each one went, with **Try again**
   if some failed. In TestRail, each test now has its result, a comment with its steps and times, and its clip.

## TestRail access

**⚙ Settings → TestRail**: enter the URL, user and API key, then **Test connection** and **Save**. The key is stored
encrypted with the system keychain (on Linux this needs a secret service such as GNOME Keyring or KWallet).

For scripts and developers: when nothing is saved in Settings and Rasto is started from a terminal, it uses these
environment variables instead:

```bash
TESTRAIL_URL=https://example.testrail.io
TESTRAIL_USERNAME=tester@example.com      # or TESTRAIL_EMAIL
TESTRAIL_API_KEY=…
```

## Loading cases from TestRail

In **① Cases**, type a case (`C1234`, `1234`) and **Load**, or a run (`R100`): the run's tests are listed with their
status; filter and click one. TestRail cases are stored as HTML; the Background comes from the preconditions and the
scenario from the steps. Older cases with plain-text steps become one step each (`step → expected result`).

History's **Load these cases** reloads a recording's cases from TestRail (same Examples row) into the queue, to
record them again, e.g. in another config.

## Posting results to TestRail

A **TestRail run** is TestRail's list of tests to work through; a **recording** is one Rasto video, which can hold
several cases of that run.

Type the run in **③ Save to → TestRail run** (`R100` or `100`; it is filled in when the cases were loaded from a
run). Once the video is saved, each case that has a TestRail id (loaded from TestRail, or a `@C<id>` tag in a
`.feature`) and a result gets a result in that run:

- the status (Passed / Failed / Blocked) and the time it took;
- a comment with the video's name, where the case is in it, every step with its time, the Examples row, your notes,
  and the console errors / warnings and network requests of that case;
- attachments: the case's clip (or the whole video when the recording has one case), its failure clip, the step log
  and the `.har` (TestRail takes files up to 256 MB).

Cases without an id or without a result are skipped, and an error for one case (e.g. not in that run) doesn't stop the
others. The Done screen lists how each case went, with **Try again** if some failed. Leave the field empty to post
nothing. The TestRail user needs permission to add results to the run.

From a script or agent, a recording posts only when it passes a run: `rasto-remote record … --run R100` (see
[Remote control](remote-control.md)).

## Rumo

Rumo is BDD test management that reads your feature files. In **⚙ Settings → Rumo**, give its address, the project
(`shop` for `/p/shop`) and an API token from your Rumo account page, then **Test connection** and **Save**; the token
is stored encrypted in the system keychain.

After a recording is saved, **Send to Rumo** on the Done screen turns it into a run there: each case finds its
scenario by its `@C<id>` tag (and its Examples row by the first value), gets its result with the notes you made, and
has its clip attached (or the whole video). The Done screen then says how many results were recorded, names any case
without a matching scenario, and links to the run. The button shows only after a save that worked.
