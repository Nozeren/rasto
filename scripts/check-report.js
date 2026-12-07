#!/usr/bin/env node
/**
 * Checks the HTML report (htmlreport.ts) and the names of what a recording leaves (output.ts) against the built code:
 * `npm run build && node scripts/check-report.js`. Plain node:assert, no test framework; exits 1 on the first failure.
 */
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const dist = path.join(__dirname, '..', 'dist');
const report = require(path.join(dist, 'htmlreport.js'));
const output = require(path.join(dist, 'output.js'));

let count = 0;
async function check(name, fn) {
  await fn();
  count += 1;
  console.log(`ok - ${name}`);
}

const step = (at, label, text, more = {}) => ({ at, step: label, text, ...more });
const base = { video: '01_C1-C2_fail.mp4', subject: 'checkout', config: 'staging_chrome', startedAt: '2026-12-07T13:37:46.003Z', duration: '00:24.7', overall: 'fail', browserConsole: 'captured', rasto: '9.9.9' };
const failedRun = {
  ...base,
  cases: [
    { id: 'C1', row: null, title: 'Pay by card', result: 'pass', steps: [step('00:00.0', 'Step 1/1', 'Given I pay by card')] },
    {
      id: 'C2', row: '3', title: 'Pay with PayPal', result: 'fail',
      steps: [
        step('00:10.0', 'Step 1/3', 'Given I have 3 items in my cart'),
        step('00:16.8', 'Step 2/3', 'And I pay with PayPal', { console: [{ at: '00:19.3', level: 'error', text: 'PaymentError: <b>session</b> expired' }, { at: '00:19.3', level: 'warn', text: 'Retrying' }] }),
        step('00:20.3', 'Step 3/3', 'Then I see the order confirmation'),
      ],
    },
  ],
};
const text = (html) => html.replace(/<script>[\s\S]*?<\/script>|<style>[\s\S]*?<\/style>|<textarea[\s\S]*?<\/textarea>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

(async () => {
  await check('video report: the failure names the step it was marked on and the earlier step the errors start in', () => {
    const html = report.reportHtml(failedRun, 'video.mp4', []);
    const shown = text(html);
    assert.match(shown, /1 of 2 cases failed/);
    assert.match(shown, /Marked Failed while this step was on screen: 00:20\.3\s*Step 3\/3\s*Then I see the order confirmation/);
    assert.match(shown, /Errors start earlier, in Step 2\/3 And I pay with PayPal/);
    assert.match(shown, /Errors start here/);
    assert.match(shown, /Failed here/);
    // Page text is escaped, in the page and in the summary.
    assert.ok(!html.includes('<b>session</b>'));
    assert.match(html, /&lt;b&gt;session&lt;\/b&gt;/);
  });

  await check('video report: results are a word and a mark, the environment is listed, the player has its own controls', () => {
    const html = report.reportHtml(failedRun, 'video.mp4', []);
    assert.match(html, /<span class="state-chip" data-state="fail"><svg class="icon" aria-hidden="true"><use href="#i-x"><\/use><\/svg>Failed<\/span>/);
    assert.match(html, /<span class="state-chip" data-state="pass"><svg class="icon" aria-hidden="true"><use href="#i-check"><\/use><\/svg>Passed<\/span>/);
    for (const row of ['Subject', 'Config', 'Recorded', 'Length', 'What was recorded', 'Video file', 'Rasto']) assert.match(html, new RegExp(`<dt>${row}</dt>`));
    assert.match(html, /<dd>9\.9\.9<\/dd>/);
    // Native controls would cover the step label at the bottom of the frame.
    assert.ok(!/<video[^>]*\scontrols/.test(html));
    assert.match(html, /id="next-fail"/);
    assert.match(html, /id="copy"[^>]*>.*Copy summary<\/button>/);
    assert.match(html, /Copies the cases, steps and errors as Markdown/);
    // One file: nothing loaded from anywhere else.
    assert.ok(!/(src|href)="https?:/.test(html));
  });

  await check('video report: the summary is Markdown, with the same two steps', () => {
    const html = report.reportHtml(failedRun, 'video.mp4', []);
    const summary = /<textarea id="summary-text" hidden readonly>([\s\S]*?)<\/textarea>/.exec(html)[1];
    assert.match(summary, /^## Rasto report: 1 of 2 cases failed/);
    assert.match(summary, /### Failed: C2 · 3: Pay with PayPal/);
    assert.match(summary, /- Marked Failed on Step 3\/3 \(on screen from 00:20\.3\): Then I see the order confirmation/);
    assert.match(summary, /- Errors start earlier, in Step 2\/3: And I pay with PayPal/);
    assert.match(summary, /### Passed: C1: Pay by card \(1 step\)/);
  });

  await check('a run stopped before its results never reads as passed', () => {
    const stopped = { ...base, overall: 'no-result', cases: [{ id: 'C1', row: null, title: 'Pay by card', result: 'not recorded', steps: [step('00:00.0', 'Step 1/1', 'Given I pay by card')] }] };
    const shown = text(report.reportHtml(stopped, 'video.mp4', []));
    assert.match(shown, /Stopped early: no result/);
    assert.match(shown, /No result/);
    assert.ok(!/passed/i.test(shown), shown);
    const partly = { ...stopped, cases: [failedRun.cases[0], ...stopped.cases] };
    assert.match(text(report.reportHtml(partly, 'video.mp4', [])), /1 passed, 1 without a result/);
    assert.match(text(report.reportHtml({ ...base, cases: [failedRun.cases[0]] }, 'video.mp4', [])), /The case passed/);
  });

  await check('API report: calls are rows with a mark on the status and on the expectation', () => {
    const log = {
      kind: 'api', subject: 'orders-api', config: 'staging', startedAt: base.startedAt, duration: '00:05.0', overall: 'fail',
      cases: [{
        id: 'C7', row: null, title: 'Orders', result: 'fail',
        steps: [
          step('00:00.0', 'Step 1/2', 'When I ask for an unknown order', { exchanges: [{ index: 0, at: '00:00.5', method: 'GET', url: 'http://h/api/orders/9', status: 404, ms: 30, expect: [404] }] }),
          step('00:01.0', 'Step 2/2', 'Then I create one', { exchanges: [{ index: 1, at: '00:01.5', method: 'POST', url: 'http://h/api/orders', status: 201, ms: 120, failed: true, expect: [200] }, { index: 2, at: '00:02.0', method: 'GET', url: 'http://h:9/x', status: 0, ms: 1, failed: true, error: 'bad port' }] }),
        ],
      }],
    };
    const html = report.apiReportHtml(log, new Map());
    assert.match(html, /<span class="expect"><svg class="icon" aria-hidden="true"><use href="#i-check"><\/use><\/svg>expected 404<span class="vh">, met<\/span><\/span>/);
    assert.match(html, /<span class="expect bad"><svg class="icon" aria-hidden="true"><use href="#i-x"><\/use><\/svg>expected 200<span class="vh">, not met<\/span><\/span>/);
    assert.match(html, /<span class="status bad">.*no response<\/span>/);
    const shown = text(html);
    assert.match(shown, /Marked Failed on this step: Step 2\/2 Then I create one/);
    assert.match(shown, /API calls sent through Rasto \(no video\)/);
    // The error comes after the URL, not between the method and it.
    assert.match(shown, /GET\s+Failed: no response\s+http:\/\/h:9\/x\s+bad port/);
  });

  await check('names: a run with no result is …_no-result, and an old …_result log still reads', async () => {
    const stopped = [{ id: 'C310', row: null, title: 'Log in', result: null, steps: [] }];
    assert.equal(output.overallResult(stopped), 'no-result');
    assert.equal(output.baseName(1, stopped), '01_C310_no-result');
    assert.equal(output.baseName(2, []), '02_recording_no-result');
    assert.equal(output.baseName(3, [{ ...stopped[0], result: 'pass' }, stopped[0]]), '03_C310-C310_incomplete');
    assert.equal(output.baseName(4, [{ ...stopped[0], result: 'fail' }]), '04_C310_fail');
    assert.equal(output.readOverall('result'), 'no-result');
    assert.equal(output.readOverall('fail'), 'fail');
    assert.equal(output.readOverall(undefined), '');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rasto-check-'));
    try {
      const old = path.join(dir, '07_C310_result.json');
      fs.writeFileSync(old, JSON.stringify({ video: '07_C310_result.mp4', subject: 's', config: 'c', startedAt: '2026-01-01T00:00:00Z', duration: '00:01.0', overall: 'result', cases: [] }));
      assert.equal((await output.readHistoryEntry(old)).overall, 'no-result');
      assert.equal(await output.nextSeq(dir), 8);
      // A new log says which Rasto wrote it.
      const fresh = path.join(dir, '08_C310_no-result.json');
      await output.writeStepLog(fresh, path.join(dir, '08_C310_no-result.mp4'), { root: dir, subject: 's', config: 'c' }, { startedAt: '2026-01-01T00:00:00Z', durationMs: 1000, cases: stopped, timeline: [] });
      const log = JSON.parse(fs.readFileSync(fresh, 'utf-8'));
      assert.equal(log.overall, 'no-result');
      assert.equal(log.rasto, require('../package.json').version);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  console.log(`\n${count} checks passed`);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
