// run with:  node --test tests/
// uses a temporary database, so identifier.sqlite is never touched
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-test-'));
process.env.CHAT_DB_PATH = path.join(dir, 'test.sqlite');   // must be set before requiring db/

const { closeDb } = require('../db/database');
const s = require('../db/server-storage');

let n = 0;
const msg = (id, from, extra) =>
  ({ id, type: 'deliver', from, text: 'text ' + id, timestamp: 1700000000000 + ++n, ...extra });

test.after(() => {
  closeDb();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* Windows may keep the file locked */ }
});

test('registration and login', () => {
  for (const name of ['alice', 'bob', 'carol']) assert.ok(s.register(name, 'secret123').ok);
  assert.strictEqual(s.register('alice', 'secret123').error, 'username already taken');
  assert.ok(s.login('alice', 'secret123').ok);
  assert.strictEqual(s.login('alice', 'wrongpass').ok, false);
  assert.ok(s.userExists('bob'));
  assert.strictEqual(s.userExists('nobody'), false);
});

test('unknown sender is rejected', () => {
  const r = s.saveMessage(msg('x1', 'ghost', { to: 'bob' }));
  assert.deepStrictEqual(r, { ok: false, error: 'sender does not exist' });
});

test('new message, duplicate retry, id used by another sender', () => {
  const m = msg('d1', 'alice', { to: 'bob' });
  assert.deepStrictEqual(s.saveMessage(m), { ok: true, isNew: true, recipients: ['bob'] });
  assert.deepStrictEqual(s.saveMessage(m), { ok: true, isNew: false, recipients: [] });
  const hijack = s.saveMessage(msg('d1', 'bob', { to: 'alice' }));
  assert.strictEqual(hijack.ok, false);
});

test('fetchAfter returns undelivered messages in order, in server format', () => {
  s.saveMessage(msg('d2', 'alice', { to: 'bob' }));
  const all = s.fetchAfter('bob', null);
  assert.deepStrictEqual(all.map((m) => m.id), ['d1', 'd2']);
  assert.strictEqual(all[0].type, 'deliver');
  assert.strictEqual(all[0].from, 'alice');
  assert.strictEqual(all[0].to, 'bob');
  assert.strictEqual(typeof all[0].timestamp, 'number');
  assert.deepStrictEqual(s.fetchAfter('bob', 'd1').map((m) => m.id), ['d2']);
  assert.deepStrictEqual(s.fetchAfter('alice', null), []);
});

test('markDelivered removes a message from fetchAfter', () => {
  assert.strictEqual(s.markDelivered('bob', 'd1'), true);
  assert.strictEqual(s.markDelivered('bob', 'd1'), true);       // repeated ACK is harmless
  assert.strictEqual(s.markDelivered('bob', 'nope'), false);
  assert.deepStrictEqual(s.fetchAfter('bob', null).map((m) => m.id), ['d2']);
});

test('group: create, members, fan-out excludes the sender', () => {
  assert.deepStrictEqual(s.createGroup('study', ['alice', 'bob', 'carol']), { ok: true });
  assert.deepStrictEqual(s.getGroupMembers('study'), ['alice', 'bob', 'carol']);
  assert.strictEqual(s.getGroupMembers('missing'), null);
  assert.strictEqual(s.createGroup('bad', ['alice', 'ghost']).ok, false);
  const r = s.saveMessage(msg('g1', 'alice', { group: 'study' }));
  assert.deepStrictEqual(r, { ok: true, isNew: true, recipients: ['bob', 'carol'] });
  assert.strictEqual(s.saveMessage(msg('g2', 'ghost', { group: 'study' })).ok, false);
});

test('offline group member gets the missed message exactly once', () => {
  s.markDelivered('carol', 'g1');                               // carol was online
  const missed = s.fetchAfter('bob', null).filter((m) => m.id === 'g1');
  assert.strictEqual(missed.length, 1);
  assert.strictEqual(missed[0].group, 'study');
  assert.strictEqual('to' in missed[0], false);
  assert.strictEqual(s.fetchAfter('carol', null).some((m) => m.id === 'g1'), false);
});

test('group messages never appear in one-to-one history', () => {
  const texts = s.getHistory('bob', { contact: 'alice' }).map((m) => m.id);
  assert.deepStrictEqual(texts, ['d1', 'd2']);
});

test('nothing is lost when the server restarts', () => {
  closeDb();                                                    // simulates a restart
  assert.deepStrictEqual(s.fetchAfter('bob', null).map((m) => m.id), ['d2', 'g1']);
  assert.ok(s.login('alice', 'secret123').ok);
});

test('history is identical on a second device and for both users', () => {
  s.saveMessage(msg('d3', 'bob', { to: 'alice' }));
  const fromAlice = s.getHistory('alice', { contact: 'bob' });
  const fromBob = s.getHistory('bob', { contact: 'alice' });
  assert.deepStrictEqual(fromAlice.map((m) => m.id), ['d1', 'd2', 'd3']);
  assert.deepStrictEqual(fromAlice.map((m) => m.id), fromBob.map((m) => m.id));
  assert.strictEqual(fromAlice[2].to, 'alice');
  assert.deepStrictEqual(s.getHistory('bob', { group: 'study' }).map((m) => m.id), ['g1']);
});
