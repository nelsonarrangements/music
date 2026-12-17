// Run with: npm test
// Posts captures shaped like the PistonLink app's OrganCaptureSession to /organ-capture, with Resend stubbed.
// Guards against the Worker rejecting a payload the app is allowed to send (an "Other" brand once got a 400).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from './contact.js';

const TOKEN = 'test-token';

function capture(overrides = {}) {
  return {
    schemaVersion: 1,
    manufacturer: 'Rodgers',
    model: 'Trillium 750',
    serialNumber: '',
    manualCount: 2,
    generalPistonCount: 10,
    midiSourceNames: [],
    stops: [{ id: 'a', division: 'Great', name: 'Principal', onMessages: [{ hex: 'F0 31 00 01 F7' }] }],
    submitter: { email: 'organist@example.com' },
    appVersion: '1.9.4',
    ...overrides,
  };
}

async function submit(body) {
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), payload: JSON.parse(init.body) });
    return new Response('{}', { status: 200 });
  };
  try {
    const request = new Request('https://example.test/organ-capture', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-PistonLink-Token': TOKEN },
      body: JSON.stringify(body),
    });
    const env = { PISTONLINK_CAPTURE_TOKEN: TOKEN, RESEND_API_KEY: 'key' };
    const response = await worker.fetch(request, env);
    return { response, sent };
  } finally {
    globalThis.fetch = realFetch;
  }
}

test('listed manufacturer is emailed to contact@ and thanked', async () => {
  const { response, sent } = await submit(capture());
  assert.equal(response.status, 200);
  assert.equal(sent.length, 2);
  assert.match(sent[0].payload.subject, /Organ Capture: Rodgers Trillium 750/);
});

test('Ahlborn (a listed brand in the apps) is accepted', async () => {
  const { response, sent } = await submit(capture({ manufacturer: 'Ahlborn', model: 'SL300' }));
  assert.equal(response.status, 200);
  assert.match(sent[0].payload.subject, /Organ Capture: Ahlborn SL300/);
});

test('"Other" manufacturer typed by the user (Content D2600) is accepted', async () => {
  const { response, sent } = await submit(capture({ manufacturer: 'Content', model: 'D2600' }));
  assert.equal(response.status, 200);
  assert.match(sent[0].payload.subject, /Organ Capture: Content D2600/);
  assert.deepEqual(sent[0].payload.to, ['contact@nelsonarrangements.com']);
});

test('"Other" with an empty brand is accepted and labeled', async () => {
  const { response, sent } = await submit(capture({ manufacturer: '', model: 'Mystery' }));
  assert.equal(response.status, 200);
  assert.match(sent[0].payload.subject, /\(manufacturer unknown\) Mystery/);
});

test('control characters in a typed brand cannot reach the subject line', async () => {
  const { response, sent } = await submit(capture({ manufacturer: 'Evil\r\nBcc: x@example.com', model: 'X' }));
  assert.equal(response.status, 200);
  assert.doesNotMatch(sent[0].payload.subject, /[\r\n]/);
});

test('a non-string manufacturer is still rejected', async () => {
  const { response, sent } = await submit(capture({ manufacturer: 42 }));
  assert.equal(response.status, 400);
  assert.equal(sent.length, 0);
});

test('missing token, bad email, and wrong schema are still rejected', async () => {
  const noToken = await worker.fetch(
    new Request('https://example.test/organ-capture', { method: 'POST', body: JSON.stringify(capture()) }),
    { PISTONLINK_CAPTURE_TOKEN: TOKEN },
  );
  assert.equal(noToken.status, 401);
  assert.equal((await submit(capture({ submitter: { email: 'nope' } }))).response.status, 400);
  assert.equal((await submit(capture({ schemaVersion: 2 }))).response.status, 400);
});

// ---- /organ-template: single-use codes -------------------------------------------------------

function fakeKV(initial = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    async get(key) { return store.has(key) ? JSON.parse(store.get(key)) : null; },
    async put(key, value) { store.set(key, value); },
  };
}

async function redeem(code, kv, token = TOKEN) {
  const request = new Request('https://example.test/organ-template', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-PistonLink-Token': token },
    body: JSON.stringify({ code }),
  });
  return worker.fetch(request, { PISTONLINK_CAPTURE_TOKEN: TOKEN, ORGAN_TEMPLATES: kv });
}

const TEMPLATE = { templateId: 't', manufacturer: 'Rodgers', model: 'Test', manualCount: 3, stops: [] };

test('template code returns the template once, then is refused', async () => {
  const kv = fakeKV({ 'code:ABCD1234EFGH': { template: TEMPLATE, redeemedAt: null } });
  const first = await redeem('abcd-1234-efgh', kv);
  assert.equal(first.status, 200);
  assert.equal((await first.json()).templateId, 't');
  const second = await redeem('ABCD1234EFGH', kv);
  assert.equal(second.status, 410);
});

test('unknown or short template codes are 404, wrong token is 401', async () => {
  const kv = fakeKV();
  assert.equal((await redeem('ZZZZZZZZZZZZ', kv)).status, 404);
  assert.equal((await redeem('abc', kv)).status, 404);
  assert.equal((await redeem('ZZZZZZZZZZZZ', kv, 'wrong')).status, 401);
});
