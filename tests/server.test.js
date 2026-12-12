// run with:  node --test tests/
// Tests for the server (core.js and both transports) on a temporary database,
// so identifier.sqlite is never touched. The HTTP server listens on a free port.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-server-test-'));
process.env.CHAT_DB_PATH = path.join(dir, 'test.sqlite'); // must be set before requiring db/

// The transports start timers that run forever (heartbeat, offline sweep, poll timeout).
// unref() lets the test process end while they are still set.
const realSetInterval = global.setInterval;
global.setInterval = (...args) => realSetInterval(...args).unref();
const realSetTimeout = global.setTimeout;
global.setTimeout = (...args) => realSetTimeout(...args).unref();

const { WebSocket } = require('ws');
const protocols = { json: require('../protocols/json'), pipe: require('../protocols/pipe') };
const { closeDb } = require('../db/database');
const storage = require('../db/server-storage');
const core = require('../server/core');
const transportWs = require('../server/transport-ws');
const transportPoll = require('../server/transport-poll');

console.log = () => {}; // the server logs every connection; keep the test output short

let server;
let base;
const sockets = [];

test.before(async () => {
  for (const name of ['alice', 'bob', 'carol', 'dave']) storage.register(name, 'secret123');
  server = http.createServer((req, res) => {
    if (!transportPoll.handleRequest(req, res)) {
      res.writeHead(404);
      res.end();
    }
  });
  transportWs.attach(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = '127.0.0.1:' + server.address().port;
});

test.after(async () => {
  for (const socket of sockets) socket.terminate();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* Windows may keep the file locked */ }
});

// ---------- Helpers ----------

let counter = 0;
const newId = (who) => who + '-' + Date.now() + '-' + ++counter;

// POST /send with a JSON message; resolves with the parsed answer.
async function post(message, token) {
  const response = await fetch('http://' + base + '/send' + (token ? '?token=' + token : ''), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(message),
  });
  return response.json();
}

// Logs in over long polling; resolves with the token.
async function pollLogin(user) {
  const ack = await post({ type: 'hello', id: newId(user), from: user, text: 'secret123', timestamp: Date.now() });
  assert.strictEqual(ack.type, 'ack', JSON.stringify(ack));
  return ack.token;
}

// One GET /poll; resolves with the list of messages.
async function poll(user, token, after) {
  const url = 'http://' + base + '/poll?user=' + user + '&token=' + token + (after ? '&after=' + encodeURIComponent(after) : '');
  const response = await fetch(url);
  return response.json();
}

// A WebSocket phone that has logged in. received holds every decoded message.
async function wsLogin(user, format) {
  const protocol = protocols[format || 'json'];
  const socket = new WebSocket('ws://' + base + '/?format=' + protocol.name);
  sockets.push(socket);
  const phone = { socket, protocol, user, received: [], waiters: [] };
  socket.on('message', (data) => {
    const message = protocol.decode(data.toString());
    // Like net.js: confirm every delivered message (unless the test turns it off).
    if (message.type === 'deliver' && !phone.noAck) {
      socket.send(protocol.encode({ type: 'ack', id: message.id, from: user, timestamp: Date.now() }));
    }
    phone.received.push(message);
    for (const waiter of phone.waiters.slice()) waiter();
  });
  await new Promise((resolve) => socket.on('open', resolve));
  socket.send(protocol.encode({ type: 'hello', id: newId(user), from: user, text: 'secret123', timestamp: Date.now() }));
  await waitFor(phone, (m) => m.type === 'ack' && m.text === 'hello ' + user);
  return phone;
}

// Resolves with the first message (already received or still to come) that passes check.
function waitFor(phone, check, ms) {
  return new Promise((resolve, reject) => {
    const timer = realSetTimeout(() => reject(new Error('timed out waiting')), ms || 2000);
    const look = () => {
      const found = phone.received.find(check);
      if (found) {
        clearTimeout(timer);
        phone.waiters.splice(phone.waiters.indexOf(look), 1);
        resolve(found);
      }
    };
    phone.waiters.push(look);
    look();
  });
}

const sleep = (ms) => new Promise((resolve) => realSetTimeout(resolve, ms));

function wsSend(phone, message) {
  phone.socket.send(phone.protocol.encode(message));
}

function sendMessage(from, to, text, extra) {
  return Object.assign({ type: 'send', id: newId(from), from: from, to: to, text: text, timestamp: Date.now() }, extra || {});
}

// ---------- B1: several devices per user ----------

test('core: a user with two devices gets each message on both, and stays online until both leave', () => {
  const gotA = [];
  const gotB = [];
  const deviceA = (m) => { gotA.push(m); return true; };
  const deviceB = (m) => { gotB.push(m); return false; }; // this one is between polls
  const before = core.countOnlineUsers();
  core.registerUser('dave', deviceA);
  core.registerUser('dave', deviceB);
  core.registerUser('dave', deviceA); // a poll registers again: no change
  assert.strictEqual(core.countOnlineUsers(), before + 1);

  const replies = [];
  core.handleIncoming(sendMessage('carol', 'dave', 'hi both'), (m) => replies.push(m));
  assert.strictEqual(gotA.length, 1);
  assert.strictEqual(gotB.length, 1);
  assert.strictEqual(replies[0].text, 'delivered'); // one device took it

  core.unregisterUser('dave', deviceA);
  assert.strictEqual(core.countOnlineUsers(), before + 1); // deviceB is still there
  core.handleIncoming(sendMessage('carol', 'dave', 'only B'), (m) => replies.push(m));
  assert.strictEqual(replies[1].text, 'queued'); // deviceB did not take it
  core.unregisterUser('dave', deviceB);
  assert.strictEqual(core.countOnlineUsers(), before);
});

test('poll: two polling devices of one user each keep their own held request', async () => {
  const tokenA = await pollLogin('alice');
  const tokenB = await pollLogin('alice');
  // Both devices hold a request at the same time.
  const heldA = poll('alice', tokenA);
  const heldB = poll('alice', tokenB);
  await sleep(100);
  assert.strictEqual(transportPoll.countHeldPolls() >= 2, true);

  const bobToken = await pollLogin('bob');
  const sent = sendMessage('bob', 'alice', 'to both phones');
  const ack = await post(sent, bobToken);
  assert.strictEqual(ack.text, 'delivered');
  const [listA, listB] = await Promise.all([heldA, heldB]);
  assert.deepStrictEqual(listA.map((m) => m.id), [sent.id]);
  assert.deepStrictEqual(listB.map((m) => m.id), [sent.id]);
});

test('ws: a second WebSocket device gets live messages while the first keeps working', async () => {
  const one = await wsLogin('carol');
  const two = await wsLogin('carol', 'pipe');
  const bob = await wsLogin('bob');
  const sent = sendMessage('bob', 'carol', 'hello carol');
  wsSend(bob, sent);
  await waitFor(one, (m) => m.type === 'deliver' && m.id === sent.id);
  await waitFor(two, (m) => m.type === 'deliver' && m.id === sent.id);

  // The second device leaves; the first still gets messages.
  two.socket.close();
  await sleep(100);
  const again = sendMessage('bob', 'carol', 'still there?');
  wsSend(bob, again);
  await waitFor(one, (m) => m.type === 'deliver' && m.id === again.id);
});

// ---------- B2: the phone list for GET /stats ----------

test('stats: each logged-in connection is listed with its transport, format, address and since', async () => {
  const pipePhone = await wsLogin('dave', 'pipe');
  const token = await pollLogin('dave');
  const held = poll('dave', token);
  await sleep(50);
  const phones = transportWs.listPhones().concat(transportPoll.listPhones()).filter((p) => p.user === 'dave');
  const ws = phones.find((p) => p.transport === 'ws');
  const polling = phones.find((p) => p.transport === 'poll');
  assert.deepStrictEqual(Object.keys(ws).sort(), ['address', 'format', 'since', 'transport', 'user']);
  assert.strictEqual(ws.format, 'pipe');
  assert.strictEqual(ws.address, '127.0.0.1');
  assert.strictEqual(typeof ws.since, 'number');
  assert.strictEqual(polling.format, 'json');
  assert.strictEqual(polling.address, '127.0.0.1');

  // A socket that never logged in is not a phone; a closed one is gone.
  const stranger = new WebSocket('ws://' + base + '/');
  sockets.push(stranger);
  await new Promise((resolve) => stranger.on('open', resolve));
  assert.strictEqual(transportWs.listPhones().filter((p) => p.user === 'dave').length, 1);
  pipePhone.socket.close();
  await sleep(100);
  assert.strictEqual(transportWs.listPhones().some((p) => p.user === 'dave'), false);

  // Answer the held poll so the test can end.
  const bob = await wsLogin('bob');
  wsSend(bob, sendMessage('bob', 'dave', 'wake up'));
  await held;
});

// ---------- B3: history of all chats at once ----------

test('history with neither to nor group returns all of my chats, oldest first, each with to or group', () => {
  storage.register('erin', 'secret123');
  storage.register('frank', 'secret123');
  const replies = [];
  const reply = (m) => replies.push(m);
  const at = Date.now();
  core.handleIncoming({ type: 'send', id: 'h1', from: 'erin', to: 'frank', text: 'one', timestamp: at }, reply);
  core.handleIncoming({ type: 'send', id: 'h2', from: 'frank', to: 'erin', text: 'two', timestamp: at + 1 }, reply);
  core.handleIncoming({ type: 'create-group', id: 'h3', from: 'erin', group: 'Hist', text: 'frank', timestamp: at + 2 }, reply);
  core.handleIncoming({ type: 'send', id: 'h4', from: 'frank', group: 'Hist', text: 'four', timestamp: at + 3 }, reply);
  core.handleIncoming({ type: 'send', id: 'h5', from: 'frank', to: 'alice', text: 'not erin\'s', timestamp: at + 4 }, reply);

  let answer = null;
  core.handleIncoming({ type: 'history', id: 'hq', from: 'erin', timestamp: Date.now() }, (m) => { answer = m; });
  assert.strictEqual(answer.type, 'history');
  const list = JSON.parse(answer.text);
  assert.deepStrictEqual(list.map((m) => m.id), ['h1', 'h2', 'h3', 'h4']);
  assert.strictEqual(list[0].to, 'frank');
  assert.strictEqual(list[1].to, 'erin');
  assert.strictEqual(list[2].group, 'Hist');
  assert.strictEqual(list[2].text, 'erin created the group with erin, frank');
  assert.strictEqual(list[3].group, 'Hist');
  for (const m of list) assert.strictEqual((m.to === undefined) !== (m.group === undefined), true);

  // One chat still works, and both at once is refused.
  core.handleIncoming({ type: 'history', id: 'hq2', from: 'erin', to: 'frank', timestamp: Date.now() }, (m) => { answer = m; });
  assert.deepStrictEqual(JSON.parse(answer.text).map((m) => m.id), ['h1', 'h2']);
  core.handleIncoming({ type: 'history', id: 'hq3', from: 'erin', to: 'frank', group: 'Hist', timestamp: Date.now() }, (m) => { answer = m; });
  assert.strictEqual(answer.type, 'error');
});

test('storage: all-chats history keeps only the newest 200', () => {
  const at = Date.now();
  for (let i = 0; i < 205; i++) {
    storage.saveMessage({ id: 'many-' + i, type: 'deliver', from: 'carol', to: 'dave', text: 'n' + i, timestamp: at + i });
  }
  const list = storage.getHistory('dave', { limit: 200 });
  assert.strictEqual(list.length, 200);
  assert.strictEqual(list[list.length - 1].id, 'many-204');
  for (let i = 1; i < list.length; i++) assert.ok(list[i].seq > list[i - 1].seq);
});

// ---------- B4: delivery receipts ----------

test('receipt: a one-to-one sender hears "delivered" when the recipient acks, once', async () => {
  for (const name of ['gina', 'hank', 'ivy']) storage.register(name, 'secret123');
  const gina = await wsLogin('gina');
  const hank = await wsLogin('hank', 'pipe');
  const sent = sendMessage('gina', 'hank', 'are you there');
  wsSend(gina, sent);
  await waitFor(hank, (m) => m.type === 'deliver' && m.id === sent.id);
  // The server's own ack, then the receipt.
  await waitFor(gina, (m) => m.type === 'ack' && m.id === sent.id && gina.received.filter((x) => x.id === sent.id).length >= 2);
  const acks = gina.received.filter((m) => m.id === sent.id);
  assert.strictEqual(acks[0].text, 'delivered');
  assert.deepStrictEqual([acks[1].type, acks[1].from, acks[1].to, acks[1].text], ['ack', 'server', 'gina', 'delivered']);

  // A repeated ack changes nothing: no second receipt.
  wsSend(hank, { type: 'ack', id: sent.id, from: 'hank', timestamp: Date.now() });
  await sleep(150);
  assert.strictEqual(gina.received.filter((m) => m.id === sent.id).length, 2);
});

test('receipt: an offline recipient\'s ack arrives later; groups count "N of M"', async () => {
  const gina = await wsLogin('gina');
  const hank = await wsLogin('hank');
  const create = { type: 'create-group', id: newId('gina'), from: 'gina', group: 'Receipts', text: 'hank, ivy', timestamp: Date.now() };
  wsSend(gina, create);
  await waitFor(gina, (m) => m.id === create.id && m.text === 'queued'); // ivy is offline
  await waitFor(gina, (m) => m.id === create.id && m.text === 'delivered 1 of 2');

  const sent = sendMessage('gina', null, 'team message', { group: 'Receipts' });
  delete sent.to;
  wsSend(gina, sent);
  await waitFor(hank, (m) => m.id === sent.id);
  await waitFor(gina, (m) => m.id === sent.id && m.text === 'delivered 1 of 2');

  // ivy comes online: the server replays both, ivy's phone acks, gina hears "2 of 2".
  await wsLogin('ivy');
  await waitFor(gina, (m) => m.id === create.id && m.text === 'delivered 2 of 2');
  await waitFor(gina, (m) => m.id === sent.id && m.text === 'delivered 2 of 2');
});

test('receipt: polling recipients confirm with "after", polling senders get receipts between polls', async () => {
  for (const name of ['jack', 'kim', 'lena']) storage.register(name, 'secret123');
  const jackToken = await pollLogin('jack');
  const kimToken = await pollLogin('kim');
  const lena = await wsLogin('lena');

  // lena -> kim while kim is polling: kim's next poll with after=<id> confirms it.
  const toKim = sendMessage('lena', 'kim', 'hi kim');
  wsSend(lena, toKim);
  await waitFor(lena, (m) => m.id === toKim.id && m.text === 'queued');
  const got = await poll('kim', kimToken);
  assert.deepStrictEqual(got.map((m) => m.id), [toKim.id]);
  assert.strictEqual(lena.received.filter((m) => m.id === toKim.id).length, 1); // not confirmed yet
  const heldKim = poll('kim', kimToken, toKim.id);
  await waitFor(lena, (m) => m.id === toKim.id && m.text === 'delivered' && m.from === 'server'
    && lena.received.filter((x) => x.id === toKim.id).length === 2);

  // jack (polling, between polls) sends to kim; the receipt waits for jack's next poll.
  const toJack = sendMessage('lena', 'jack', 'lower seq, not confirmed yet');
  wsSend(lena, toJack);
  await waitFor(lena, (m) => m.id === toJack.id);
  assert.deepStrictEqual((await poll('jack', jackToken)).map((m) => m.id), [toJack.id]); // jack is online now
  const fromJack = sendMessage('jack', 'kim', 'hi from jack');
  assert.strictEqual((await post(fromJack, jackToken)).text, 'delivered'); // kim's held poll took it
  await heldKim;
  const kimConfirms = poll('kim', kimToken, fromJack.id); // held afterwards; ended below
  await sleep(100);
  const jackList = await poll('jack', jackToken); // no "after": toJack is not confirmed
  assert.deepStrictEqual(jackList.map((m) => [m.type, m.id]), [['ack', fromJack.id], ['deliver', toJack.id]]);
  assert.deepStrictEqual([jackList[0].from, jackList[0].text], ['server', 'delivered']);

  // A poll whose "after" is a receipt id (jack's own message) must not skip the delivery before it.
  assert.deepStrictEqual(core.fetchForPoll('jack', fromJack.id).map((m) => m.id), [toJack.id]);
  wsSend(lena, sendMessage('lena', 'kim', 'end kim hold'));
  await kimConfirms;
});

// ---------- B5: a resent create-group ----------

test('create-group: a resend with the same id is answered "duplicate", a new id "Group already exists"', () => {
  const answers = [];
  const create = { type: 'create-group', id: newId('alice'), from: 'alice', group: 'Resent', text: 'bob', timestamp: Date.now() };
  core.handleIncoming(create, (m) => answers.push(m));
  core.handleIncoming(Object.assign({}, create), (m) => answers.push(m));
  core.handleIncoming(Object.assign({}, create, { id: newId('alice') }), (m) => answers.push(m));
  core.handleIncoming(Object.assign({}, create, { from: 'bob' }), (m) => answers.push(m)); // someone else's id
  assert.strictEqual(answers[0].type, 'ack');
  assert.deepStrictEqual([answers[1].type, answers[1].text], ['ack', 'duplicate']);
  assert.deepStrictEqual([answers[2].type, answers[2].text], ['error', 'Group already exists']);
  assert.strictEqual(answers[3].type, 'error');
  assert.deepStrictEqual(storage.getGroupMembers('Resent'), ['alice', 'bob']);
});
