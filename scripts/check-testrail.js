#!/usr/bin/env node
/**
 * Checks how a TestRail case becomes steps (testrail.ts caseFeature) against the built code:
 * `npm run build && node scripts/check-testrail.js`. Plain node:assert, no network; exits 1 on the first failure.
 */
const assert = require('node:assert/strict');
const path = require('path');
const { caseFeature } = require(path.join(__dirname, '..', 'dist', 'testrail.js'));

let count = 0;
function check(name, fn) {
  fn();
  count += 1;
  console.log(`ok - ${name}`);
}
const texts = (steps) => steps.map((s) => `${s.keyword} ${s.text}`.trim());

check('text template, only Given / When / Then lines: a scenario with its keywords', () => {
  const f = caseFeature({ id: 1, title: 'Log in', custom_steps: 'Given I am on the login page\nWhen I log in\nThen I see my account' });
  assert.deepEqual(texts(f.scenarios[0].steps), ['Given I am on the login page', 'When I log in', 'Then I see my account']);
  assert.equal(f.scenarios[0].caseId, 'C1');
  assert.equal(f.scenarios[0].name, 'Log in');
});

check('text template, prose mixed with a Then line: one step per line, none dropped', () => {
  const f = caseFeature({ id: 2, title: 'Log in', custom_steps: 'Open the login page\nEnter the user and password\nThen the dashboard shows' });
  assert.deepEqual(texts(f.scenarios[0].steps), ['Open the login page', 'Enter the user and password', 'Then the dashboard shows']);
});

check('text template, prose only: one step per line', () => {
  const f = caseFeature({ id: 3, title: 'T', custom_steps: 'Open the page\n\n  Press   Save  ' });
  assert.deepEqual(texts(f.scenarios[0].steps), ['Open the page', 'Press Save']);
});

check('a Background in the preconditions stays a background, and no step is doubled', () => {
  const f = caseFeature({ id: 4, title: 'T', custom_preconds: 'Background:\nGiven a customer exists', custom_steps: 'When I log in\nThen I see my account' });
  assert.deepEqual(texts(f.background), ['Given a customer exists']);
  assert.deepEqual(texts(f.scenarios[0].steps), ['When I log in', 'Then I see my account']);
});

check('preconditions without a Background line are not lost, and no step is doubled', () => {
  const f = caseFeature({ id: 5, title: 'T', custom_preconds: 'Given a customer exists', custom_steps: 'When I log in\nThen I see my account' });
  const all = [...texts(f.background), ...texts(f.scenarios[0].steps)];
  assert.equal(all.filter((t) => t === 'When I log in').length, 1);
  assert.equal(all.filter((t) => t === 'Then I see my account').length, 1);
  assert.ok(f.scenarios[0].steps.length >= 2);
});

check('a case that already has a Scenario line is read as before', () => {
  const f = caseFeature({ id: 6, title: 'T', custom_steps: 'Scenario: Pay\nGiven a cart\nThen I pay' });
  assert.deepEqual(texts(f.scenarios[0].steps), ['Given a cart', 'Then I pay']);
  assert.equal(f.scenarios[0].name, 'Pay');
});

check('separated steps: content and expected, one step each', () => {
  const f = caseFeature({ id: 7, title: 'T', custom_steps_separated: [{ content: 'Open the page', expected: 'It opens' }, { content: 'Press Save' }] });
  assert.deepEqual(texts(f.scenarios[0].steps), ['Open the page → It opens', 'Press Save']);
});

check('no steps at all: a scenario without steps (the app refuses to record it)', () => {
  const f = caseFeature({ id: 8, title: 'T' });
  assert.equal(f.scenarios[0].steps.length, 0);
});

console.log(`\n${count} checks passed`);
