// 16.11.26

const test = require('node:test');
const assert = require('node:assert');
const { versionCode, readAnswer, shouldPropose } = require('../updater');

const SHA = 'a'.repeat(64);
const answer = (latest) => ({ package: 'it.luca.scdownloader.windows', update_available: true, latest });

test('versione del programma come numero crescente per AiSlopHub', () => {
  assert.strictEqual(versionCode('1.0.0'), 10000);
  assert.strictEqual(versionCode('1.1.0'), 10100);
  assert.strictEqual(versionCode('2.10.3'), 21003);
  assert.ok(versionCode('1.10.0') > versionCode('1.9.9'));
});

test('aggiornamento proposto solo se più nuovo, per Windows e con lo SHA-256', () => {
  const latest = { version_code: 10100, version_name: '1.1.0', download_url: 'https://hub/d/x/10100', sha256: SHA, platform: 'windows' };

  assert.deepStrictEqual(readAnswer(answer(latest), 10000), latest);
  assert.strictEqual(readAnswer(answer(latest), 10100), null);
  assert.strictEqual(readAnswer({ update_available: false }, 10000), null);
  assert.strictEqual(readAnswer(null, 10000), null);
  assert.strictEqual(readAnswer(answer({ ...latest, sha256: 'x' }), 10000), null);
  assert.strictEqual(readAnswer(answer({ ...latest, platform: 'android' }), 10000), null);
});

test('"Più tardi" nasconde la stessa versione per un giorno, non quelle obbligatorie', () => {
  const now = 1_000_000;
  const latest = { version_code: 10100 };
  const later = { later_code: 10100, later_until: now + 1000 };

  assert.strictEqual(shouldPropose(latest, {}, now), true);
  assert.strictEqual(shouldPropose(latest, later, now), false);
  assert.strictEqual(shouldPropose(latest, later, now + 2000), true);
  assert.strictEqual(shouldPropose({ version_code: 10200 }, later, now), true);
  assert.strictEqual(shouldPropose({ ...latest, mandatory: true }, later, now), true);
  assert.strictEqual(shouldPropose(latest, later, now, true), true);
});
