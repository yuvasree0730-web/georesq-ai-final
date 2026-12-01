'use strict';
const test = require('node:test');
const assert = require('node:assert');
const o = require('./orchestrator');
const app = require('./server');

test('intake rejects bad mime type and flags simulated coordinates', () => {
  const bad = o.imageryIntake({ image: { mimeType: 'application/pdf', data: 'abc' } }, { requireImage: true });
  assert.strictEqual(bad.valid, false);
  const ok = o.imageryIntake({ metadata: {} }, { requireImage: false });
  assert.strictEqual(ok.meta.coordinateSource, 'simulated');
});

test('intake rejects non-base64 data', () => {
  const r = o.imageryIntake({ image: { mimeType: 'image/png', data: '<script>' } }, { requireImage: true });
  assert.strictEqual(r.valid, false);
});

test('normalizeDetections drops invalid boxes and clamps values', () => {
  const out = o.normalizeDetections([
    { class: 'person', box_2d: [10, 10, 50, 50], confidence: 2 },
    { class: 'dragon', box_2d: [1, 1, 2, 2] },
    { class: 'vehicle', box_2d: [50, 50, 10, 10] }
  ]);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].confidence, 1);
});

test('georeferencing: centre pixel maps to drone position', () => {
  const { meta } = o.imageryIntake({ metadata: { lat: 10, lon: 20 } }, { requireImage: false });
  const g = o.georeference([{ id: 1, class: 'person', box_2d: [490, 490, 510, 510], confidence: 1 }], meta);
  assert.ok(Math.abs(g.detections[0].lat - 10) < 1e-4);
  assert.ok(Math.abs(g.detections[0].lon - 20) < 1e-4);
  assert.strictEqual(g.report.meetsTarget, true);
  assert.match(g.report.disclaimer, /SIMULATED/);
});

test('sample run executes all 6 agents', () => {
  const r = o.runSample();
  assert.strictEqual(r.agents.length, 6);
  assert.ok(r.detections.length > 0);
  assert.match(r.mode, /SAMPLE/);
  assert.ok(r.response.actions.length > 0);
});

test('live run works with an injected fake vision model', async () => {
  const fake = async () => ({ detections: [{ class: 'building', box_2d: [100, 100, 300, 300], confidence: 0.9 }], damage: { severity: 2, affected_percent: 30, roads_blocked: false, summary: 'ok' } });
  const r = await o.runLive({ image: { mimeType: 'image/jpeg', data: 'AAAA' }, metadata: {} }, { vision: fake });
  assert.strictEqual(r.detections.length, 1);
  assert.strictEqual(r.damage.severity, 'Moderate');
});

test('API: health and sample endpoints respond', async () => {
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const health = await (await fetch(`${base}/api/health`)).json();
  assert.strictEqual(health.ok, true);
  const sample = await (await fetch(`${base}/api/sample`)).json();
  assert.strictEqual(sample.agents.length, 6);
  const bad = await fetch(`${base}/api/analyze`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  assert.ok([400, 503].includes(bad.status));
  server.close();
});
