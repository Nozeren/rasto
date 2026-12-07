#!/usr/bin/env node
/**
 * MCP server (stdio) for Rasto's remote control, so an agent can record a run the way a person does with the hotkeys.
 * No dependencies: it speaks the few JSON-RPC messages a tools-only server needs (initialize, tools/list, tools/call).
 *
 *   claude mcp add rasto -- node path/to/rasto/bin/rasto-mcp.js
 */
const readline = require('readline');
const rasto = require('./remote-client');

const TOOLS = [
  {
    name: 'rasto_windows',
    description: 'Lists the windows and screens Rasto can record (their titles), to pick one for rasto_record.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'rasto_tabs',
    description:
      'Lists the tabs (title and URL) of the browser on Rasto\'s debugging port (⚙ Settings → Browser). A tab is ' +
      'recorded through DevTools, so the browser can run headless: pass `tab` to rasto_record instead of `window`.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'rasto_record',
    description:
      'Starts recording a .feature file or a .md guide (or `steps`: Gherkin text): every Scenario (every Examples ' +
      'row) is queued, and the first window or screen whose title contains `window` (or the first browser tab whose ' +
      'title or URL contains `tab`) is recorded, with the current step burned into the video. A tab needs no screen ' +
      'and starts at once (no countdown, no HUD). With `api: true` instead of window/tab it is an API recording: no ' +
      'video, it starts at once, and every request you send with rasto_request is logged under the current step ' +
      '(the evidence of a backend test). Then drive it with rasto_control.',
    inputSchema: {
      type: 'object',
      properties: {
        feature: { type: 'string', description: 'Path to a .feature file, or a .md guide (# title + numbered steps)' },
        steps: { type: 'string', description: 'Instead of feature: Gherkin text, a Feature/Scenario or plain Given/When/Then lines (a @C123 tag above a Scenario names its case)' },
        api: { type: 'boolean', description: 'An API recording (no video, no window or tab): send its requests with rasto_request' },
        window: { type: 'string', description: 'Part of the window or screen title to record, e.g. "Chromium"' },
        tab: { type: 'string', description: 'Instead of window: part of a browser tab title or URL (see rasto_tabs), e.g. "localhost:3000"' },
        subject: { type: 'string', description: 'Output subject folder (optional, defaults to the last one used)' },
        config: { type: 'string', description: 'Output config folder (optional, defaults to the last one used)' },
        run: { type: 'string', description: 'TestRail run (e.g. "R100") to post each case\'s result to once saved, with its clip, step log and .har attached (optional)' },
      },
    },
  },
  {
    name: 'rasto_request',
    description:
      'Sends an HTTP request from Rasto during an API recording (rasto_record with api: true) and logs it under the ' +
      'current step: method, URL, status, time, headers and bodies, with secrets (credential headers, password and ' +
      'token fields) masked in what is stored. Answers the real response: { ok, status, statusText, headers, body ' +
      '(text, or base64 with bodyEncoding), truncated (body cut at 64 KB), bodySize, timeMs, failed, logged { index, case, step } }. failed is true for a 4xx / 5xx, or, ' +
      'with expect, for any status not in it (a negative test: expect 404, and a 404 is not a failure; the evidence ' +
      'and report show "expected 404 ✓"). ok is false when there was no response (connection refused, DNS, ' +
      'timeout), with error. The call is filed under the step current when it was sent. http and https only; ' +
      'redirects are returned, not followed; refused when no API recording runs.',
    inputSchema: {
      type: 'object',
      properties: {
        method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'], description: 'Default GET' },
        url: { type: 'string', description: 'http:// or https:// URL' },
        headers: { type: 'object', additionalProperties: { type: 'string' }, description: 'Request headers, e.g. { "Authorization": "Bearer …" }' },
        body: { type: 'string', description: 'Request body as text (up to 1 MB)' },
        json: { description: 'Instead of body: a JSON value, sent with Content-Type: application/json' },
        timeoutMs: { type: 'number', description: 'Default 30000, at most 120000' },
        expect: {
          description: 'The status this call should get, or a list (e.g. 404, or [200, 204]): failed then means "not one of these"',
          oneOf: [{ type: 'integer' }, { type: 'array', items: { type: 'integer' } }],
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'rasto_exchange',
    description:
      'Logs an HTTP exchange made elsewhere (by your own client) under the current step of the API recording, as ' +
      'rasto_request would have: { request { method, url, headers?, body? }, response { status, statusText?, headers?, ' +
      'body? } or error (no response), startedAt (ISO time), timeMs }. Bodies are text, stored up to 1 MB, secrets ' +
      'masked. Prefer rasto_request, which also performs the call.',
    inputSchema: {
      type: 'object',
      properties: {
        request: { type: 'object', properties: { method: { type: 'string' }, url: { type: 'string' }, headers: { type: 'object' }, body: { type: 'string' } }, required: ['url'] },
        response: { type: 'object', properties: { status: { type: 'number' }, statusText: { type: 'string' }, headers: { type: 'object' }, body: { type: 'string' } }, required: ['status'] },
        error: { type: 'string', description: 'Why there was no response' },
        startedAt: { type: 'string', description: 'ISO date and time the request started' },
        timeMs: { type: 'number' },
      },
      required: ['request'],
    },
  },
  {
    name: 'rasto_control',
    description:
      'Drives the running recording like the hotkeys: next / previous step, pause (toggles), pass / fail / blocked ' +
      '(closes the current case, the next one starts; after the last one the video is saved), done (ends a guide on ' +
      'its last step), stop. Returns the status; during an API recording a short answer instead: { ok, case, step, ' +
      'stepIndex, steps, result? (the case a pass / fail / blocked just closed), ended? } (rasto_status has the rest). ' +
      'With a guide, wait while the status has a `card` (a title or part ' +
      'card covers the screen) before acting.',
    inputSchema: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['next', 'previous', 'pause', 'pass', 'fail', 'blocked', 'done', 'stop'] } },
      required: ['action'],
    },
  },
  {
    name: 'rasto_note',
    description:
      'Adds a note to the step on screen while recording: it shows above the step label in the video for a few ' +
      'seconds and is kept under that step in the step log, the History, the HTML report and the TestRail comment. ' +
      'Use it to say what you are checking or why ("Checking the total is 27.00", "Retrying: the first login timed ' +
      'out"). One line, up to 500 characters; never put secrets in it. During an API recording it answers like ' +
      'rasto_control: { ok, case, step, stepIndex, steps, note }.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', maxLength: 500 } },
      required: ['text'],
    },
  },
  {
    name: 'rasto_status',
    description:
      'Rasto state: view, kind (guide or cases), recording / paused / compressing, card (the guide card on screen, ' +
      'or null), current case and step, results, the saved file (plus its chapters .md for a guide), and testrail: how ' +
      'posting to the run went (state posting / done / error, per case). Wait for testrail.state to leave "posting".',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'rasto_tutorial_schema',
    description:
      'The tutorial script.json format (every field documented) and one small complete example. Read it before ' +
      'writing or editing a tutorial script for rasto_tutorial_check / rasto_tutorial_render.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'rasto_tutorial_check',
    description:
      'Dry run of a tutorial script.json in a headless Chrome: the setup, then every step in order. Answers when done ' +
      '(about 1-2 min for 30 steps) with, per step, ok / error / skipped (it stops at the first error), the page path ' +
      'and a screenshot after it, and whether each element a step uses and its callout target was exactly one ' +
      'visible element (with a screenshot outlining it). It changes the app data like a real run: restart the app ' +
      'fresh before rendering.',
    inputSchema: {
      type: 'object',
      properties: {
        script: { type: 'string', description: 'Absolute path of the script.json' },
        baseUrl: { type: 'string', description: 'Run against this URL instead of the script\'s app.baseUrl (optional)' },
        strict: { type: 'boolean', description: 'Default true: an element a click, fill, hover or select uses must be exactly one visible element, else the step fails. false: only warn.' },
      },
      required: ['script'],
    },
  },
  {
    name: 'rasto_tutorial_render',
    description:
      'Renders a tutorial script.json to an MP4 with captions (.srt) and chapters (.md), in the background inside ' +
      'Rasto: capture (headless Chrome), voice (local Piper TTS), compose. Answers { job } at once; poll ' +
      'rasto_tutorial_status. Cached stages are reused: editing only narration redoes voice + compose; changing actions ' +
      'redoes capture (needs a fresh app instance). Without output, the video goes to the recordings folder under ' +
      'tutorials/<slug>/ and shows in History.',
    inputSchema: {
      type: 'object',
      properties: {
        script: { type: 'string', description: 'Absolute path of the script.json' },
        baseUrl: { type: 'string', description: 'Capture against this URL instead of app.baseUrl (optional)' },
        stages: { type: 'array', items: { type: 'string', enum: ['capture', 'voice', 'compose'] }, description: 'Stages to run (default all; unchanged ones are reused from cache)' },
        voice: { type: 'string', description: 'Piper voice name, a model in the Piper voices folder (default en_US-ryan-high)' },
        output: { type: 'string', description: 'Absolute .mp4 path (optional)' },
        displayHost: { type: 'string', description: 'Host shown in the video\'s address bar instead of the real one, e.g. app.example.com (optional; else app.displayHost)' },
      },
      required: ['script'],
    },
  },
  {
    name: 'rasto_tutorial_status',
    description:
      'State of a tutorial job (default: the latest): state (queued, running, done, error), stage, progress 0-1 and the ' +
      'log tail. When a render is done: video, srt, chaptersMd and plan (length, chapters, each step\'s start/end ' +
      'and narration span in seconds, voice pauses over 1.2 s). Use the step times with rasto_frames to review it. ' +
      'Without job: the latest job, plus `jobs` listing the recent ones.',
    inputSchema: { type: 'object', properties: { job: { type: 'string', description: 'Job id from rasto_tutorial_render or rasto_tutorial_check (optional)' } } },
  },
  {
    name: 'rasto_tutorial_cancel',
    description: 'Stops a tutorial job (default: the running one, else the next queued). Stages that finished stay cached.',
    inputSchema: { type: 'object', properties: { job: { type: 'string' } } },
  },
  {
    name: 'rasto_frames',
    description:
      'Extracts still frames (JPEG) from a video so you can look at them: a tutorial render or a recording. Give ' +
      'video (path) or recording (id from rasto_recordings, or its path), and at (seconds), every (seconds; at most ' +
      '60 frames per call, 200 at width <= 480; page with from/to, the answer gives next.from) or step ({ case, step }: ' +
      'the start and end of that step; step is its number as rasto_evidence lists it, or a tutorial step id). Answers ' +
      'the file paths with their times; read the images to see them. An API recording has no video: use ' +
      'rasto_evidence for it.',
    inputSchema: {
      type: 'object',
      properties: {
        video: { type: 'string', description: 'Absolute path of an .mp4' },
        recording: { type: 'string', description: 'A recording id from rasto_recordings, or the path of its .mp4/.json (default: the latest)' },
        at: { type: 'array', items: { type: 'number' }, description: 'Times in seconds' },
        every: { type: 'number', description: 'One frame every N seconds' },
        from: { type: 'number', description: 'With every: start here (seconds)' },
        to: { type: 'number', description: 'With every: stop here (seconds)' },
        step: {
          type: 'object',
          properties: { case: { type: 'string', description: 'Case id (e.g. C101, or C101.guest for an Examples row)' }, step: { type: ['number', 'string'] } },
          required: ['step'],
        },
        width: { type: 'number', description: 'Width in pixels (default 960)' },
      },
    },
  },
  {
    name: 'rasto_recordings',
    description:
      'Recent recordings, newest first, as History lists them (test runs, guides, rendered tutorials and API ' +
      'recordings, kind "api", with their .har and call counts instead of a video): id, kind, video and step log ' +
      'paths, time, subject/config, overall result and the cases with their results. filter: text in a case id, ' +
      'title, subject or config, "api", or "fail" for runs with a failed case.',
    inputSchema: { type: 'object', properties: { limit: { type: 'number', description: 'Default 20' }, filter: { type: 'string' } } },
  },
  {
    name: 'rasto_evidence',
    description:
      'Everything recorded about a run, per case and step: the step text, its time in the video (seconds), the ' +
      'result, notes, clicks and typing, console errors and warnings, failed requests from the .har (method, URL, ' +
      'status), the clips, and the HTML report path. Use it after a Fail to find what went wrong, then rasto_frames ' +
      'around that step to see it. For an API recording: each step\'s calls (index, method, URL, status, ms, ' +
      'expected when the call had expect, failed: true when not what was expected, the first 2 KB of requestBody and ' +
      'responseBody as stored with secrets masked, requestBodyCut / responseBodyCut when there is more), the .har ' +
      'with their headers and whole bodies, and the report.',
    inputSchema: {
      type: 'object',
      properties: {
        recording: { type: 'string', description: 'A recording id from rasto_recordings, or the path of its .mp4/.json (default: the latest)' },
        case: { type: 'string', description: 'Only this case (e.g. C101 or C101.guest)' },
      },
    },
  },
];

const CALLS = {
  rasto_windows: () => rasto.windows(),
  rasto_tabs: () => rasto.tabs(),
  rasto_record: (args) => rasto.record(args),
  rasto_request: (args) => rasto.request(args),
  rasto_exchange: (args) => rasto.exchange(args),
  rasto_control: (args) => rasto.control(args.action),
  rasto_note: (args) => rasto.note(args.text),
  rasto_status: () => rasto.status(),
  rasto_tutorial_schema: () => rasto.tutorialSchema(),
  rasto_tutorial_check: (args) => rasto.tutorialCheck(args),
  rasto_tutorial_render: (args) => rasto.tutorialRender(args),
  rasto_tutorial_status: (args) => rasto.tutorialStatus(args.job),
  rasto_tutorial_cancel: (args) => rasto.tutorialCancel(args.job),
  rasto_frames: (args) => rasto.frames(args),
  rasto_recordings: (args) => rasto.recordings(args),
  rasto_evidence: (args) => rasto.evidence(args),
};

function send(message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
}

async function callTool(params) {
  const call = CALLS[params.name];
  if (!call) return { content: [{ type: 'text', text: `Unknown tool ${params.name}` }], isError: true };
  try {
    const answer = await call(params.arguments ?? {});
    return { content: [{ type: 'text', text: JSON.stringify(answer, null, 2) }], isError: answer.ok === false };
  } catch (error) {
    return { content: [{ type: 'text', text: error.message }], isError: true };
  }
}

async function handle(message) {
  const { id, method, params } = message;
  if (id === undefined) return; // notifications (e.g. notifications/initialized) need no answer

  if (method === 'initialize') {
    send({
      id,
      result: {
        protocolVersion: params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'rasto', version: '0.1.0' },
      },
    });
  } else if (method === 'tools/list') {
    send({ id, result: { tools: TOOLS } });
  } else if (method === 'tools/call') {
    send({ id, result: await callTool(params) });
  } else if (method === 'ping') {
    send({ id, result: {} });
  } else {
    send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  try {
    void handle(JSON.parse(line));
  } catch {
    send({ id: null, error: { code: -32700, message: 'Parse error' } });
  }
});
