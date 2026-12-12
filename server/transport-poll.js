// transport-poll.js
// Protocol B: HTTP long polling. A thin adapter between plain HTTP requests and core.js.
//
//   POST /send                          body = one JSON message. The response is the ack or error.
//   GET  /poll?user=<name>&after=<id>&token=<token>   returns a JSON list of new messages.
//
// Logging in: POST /send with { type: "hello", from, text: <password> }. The ack
// carries a random "token" (like a session id). Every later /poll and /send must add
// ?token=<token> to the URL, so nobody can read or send messages as someone else.
// { type: "register" } is the only message that works without a token.
//
// How long polling works: the phone asks "anything new for me?". If there is,
// we answer at once. If not, we HOLD the request open and answer the moment a
// message arrives, or with an empty list after 25 seconds. Either way the
// phone immediately asks again, so there is almost always one request waiting.
//
// Messages wait in storage (see core.js) until the phone confirms it got them:
// the next poll's "after" is the id of the last message the phone received,
// and that message and everything before it are marked delivered. So if a
// response is lost on the way (Wi-Fi drops), the phone simply gets those
// messages again on its next poll.

const crypto = require('crypto'); // built into Node.js, used to make random tokens
const core = require('./core');

const POLL_TIMEOUT_MS = 25000;   // answer with an empty list after 25 seconds
const OFFLINE_AFTER_MS = 30000;  // no poll for 30 seconds -> the user is offline
const SWEEP_MS = 10000;          // how often we look for offline users
const MAX_BODY_BYTES = 64 * 1024; // refuse POST bodies bigger than 64 KB

// token -> the polling state of ONE device (one login):
// { token, username, waiting, timer, lastSeen, send, address, since, extra }
//   waiting  = the held response object (res), or null if no request is waiting
//   timer    = the 25-second timeout of the waiting request
//   lastSeen = time (ms) of the device's last poll activity
//   send     = the send function we register in core.js for this device
//   address  = the device's IP address, and since = its first poll (for the phone list)
//   extra    = receipts that came while no request was held; the next poll gets them
//              (messages need no such list: they wait in storage until confirmed)
// Keyed by token, not username: a user polling from two phones has two
// entries, so the two phones never end each other's held request.
const pollDevices = new Map();

// token -> username, one entry per successful login. (Java: Map<String, String>)
const sessions = new Map();

// Writes a JSON response and ends the request.
// "no-store" stops phone browsers from caching poll answers.
function sendJson(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

// ---------- Polling users ----------

// Returns the polling state of the device with this token, creating it on its first poll.
function getPollDevice(token, username) {
  let state = pollDevices.get(token);
  if (state === undefined) {
    state = {
      token: token, username: username, waiting: null, timer: null, lastSeen: Date.now(), send: null,
      address: '', since: Date.now(), extra: [],
    };
    // The core calls this to push a message to this device.
    state.send = (message) => pushToPoller(state, message);
    pollDevices.set(token, state);
  }
  return state;
}

// If a request is being held, answer it with this message and return true.
// If not (the phone is between two polls), return false: the message is
// already in storage, and the phone's next poll will fetch it. A receipt
// (an "ack" about one of the user's own messages) is not in storage, so it
// waits in state.extra for the next poll instead.
function pushToPoller(state, message) {
  if (state.waiting === null) {
    if (message.type === 'ack') {
      state.extra.push(message);
      return true;
    }
    return false;
  }
  answerPoll(state, [message]);
  return true;
}

// Answers the waiting request with a list of messages (possibly empty).
function answerPoll(state, messages) {
  clearTimeout(state.timer);
  const res = state.waiting;
  state.waiting = null;
  state.timer = null;
  state.lastSeen = Date.now();
  sendJson(res, 200, messages);
}

// Runs when a held request's connection closes. If we had not answered it yet,
// the phone went away while waiting (tab closed, Wi-Fi lost): forget that request.
function handlePollClosed(state, res) {
  if (state.waiting === res) {
    clearTimeout(state.timer);
    state.waiting = null;
    state.timer = null;
    state.lastSeen = Date.now();
    console.log('[poll] phone left while waiting:', state.username);
  }
}

// ---------- Logging in ----------

// Checks the password of a hello message and, if it is right, answers with
// an ack that carries a new random token for this user.
function handleLogin(message, reply) {
  const problem = core.findLoginProblem(message);
  if (problem !== null) {
    reply(core.makeError(message.id || null, null, problem));
    return;
  }
  const token = crypto.randomUUID(); // e.g. "3b241101-e2bb-4255-8caf-4136c566a962"
  sessions.set(token, message.from);
  const ack = core.makeAck(message.id || null, message.from, 'hello ' + message.from);
  ack.token = token; // an extra field, only used by polling phones
  reply(ack);
}

// True if the URL's token belongs to this username.
function isLoggedIn(url, username) {
  const owner = sessions.get(url.searchParams.get('token'));
  return owner !== undefined && owner === username;
}

function sendNotLoggedIn(res, id) {
  sendJson(res, 401, core.makeError(id || null, null, 'Log in first: send a hello with your password'));
}

// ---------- GET /poll ----------

function handlePoll(req, res, url) {
  const username = url.searchParams.get('user');
  if (!username) {
    sendJson(res, 400, core.makeError(null, null, 'Missing "user" parameter'));
    return;
  }
  if (!isLoggedIn(url, username)) {
    sendNotLoggedIn(res, null);
    return;
  }
  const state = getPollDevice(url.searchParams.get('token'), username);
  state.address = String(req.socket.remoteAddress || '').replace(/^::ffff:/, ''); // "::ffff:1.2.3.4" -> "1.2.3.4"
  core.registerUser(username, state.send); // polling = being online
  state.lastSeen = Date.now();

  // Only one waiting request per device: if an older one is still held, end it now.
  if (state.waiting !== null) {
    answerPoll(state, []);
  }

  // Confirm what the phone got (this may queue receipts), then collect what is new:
  // receipts first, so the phone's "after" ends on a real message.
  const unconfirmed = core.fetchForPoll(username, url.searchParams.get('after'));
  const missed = state.extra.concat(unconfirmed);
  state.extra = [];
  state.waiting = res;
  if (missed.length > 0) {
    answerPoll(state, missed); // messages are already waiting: answer immediately
    return;
  }
  // Nothing yet: hold the request until a message arrives or 25 seconds pass.
  state.timer = setTimeout(() => answerPoll(state, []), POLL_TIMEOUT_MS);
  res.on('close', () => handlePollClosed(state, res));
}

// ---------- POST /send ----------

function handleSend(req, res, url) {
  // The body arrives in pieces ("chunks"); collect them, then handle the whole thing.
  let body = '';
  req.on('data', (chunk) => {
    body += chunk;
    if (body.length > MAX_BODY_BYTES) {
      req.destroy(); // too big: drop the connection instead of filling memory
    }
  });
  req.on('end', () => {
    const message = core.parseMessage(body);
    if (message === null) {
      sendJson(res, 400, core.makeError(null, null, 'Body must be a JSON object'));
      return;
    }
    // The core answers through this function: the ack or error becomes the HTTP response.
    const reply = (answer) => sendJson(res, answer.type === 'error' ? 400 : 200, answer);
    if (message.type === 'register') {
      core.handleRegister(message, reply);
    } else if (message.type === 'hello') {
      handleLogin(message, reply);
    } else if (!isLoggedIn(url, message.from)) {
      sendNotLoggedIn(res, message.id);
    } else {
      core.handleIncoming(message, reply);
    }
  });
}

// ---------- Entry point ----------

// Called by server.js for every HTTP request. Returns true if this transport
// handled it, or false so server.js can serve a static file instead.
function handleRequest(req, res) {
  let url;
  try {
    url = new URL(req.url, 'http://localhost'); // splits the path and the ?query part
  } catch (err) {
    return false; // a malformed URL is not ours; the static file code answers it
  }

  if (url.pathname !== '/send' && url.pathname !== '/poll') {
    return false;
  }
  if (url.pathname === '/send' && req.method === 'POST') {
    handleSend(req, res, url);
  } else if (url.pathname === '/poll' && req.method === 'GET') {
    handlePoll(req, res, url);
  } else {
    sendJson(res, 405, core.makeError(null, null, 'Wrong method: use POST /send or GET /poll'));
  }
  return true;
}

// A polling device is online as long as it keeps polling. Every SWEEP_MS we
// remove devices that have no waiting request and have not polled for OFFLINE_AFTER_MS.
// (Deleting from a Map while looping over it is allowed in JavaScript.)
function removeInactiveUsers() {
  const now = Date.now();
  for (const [token, state] of pollDevices) {
    if (state.waiting === null && now - state.lastSeen > OFFLINE_AFTER_MS) {
      core.unregisterUser(state.username, state.send);
      pollDevices.delete(token);
    }
  }
}

// Starts the offline check. server.js calls this once at startup.
function start() {
  setInterval(removeInactiveUsers, SWEEP_MS);
}

// For the live stats: how many poll requests are being held open right now.
function countHeldPolls() {
  let count = 0;
  for (const state of pollDevices.values()) {
    if (state.waiting !== null) {
      count = count + 1;
    }
  }
  return count;
}

// For GET /stats: one entry per polling device that is still online
// (it polled in the last 30 seconds, or has a request held open).
function listPhones() {
  const phones = [];
  for (const state of pollDevices.values()) {
    phones.push({ user: state.username, transport: 'poll', format: 'json', address: state.address, since: state.since });
  }
  return phones;
}

module.exports = { handleRequest, start, countHeldPolls, removeInactiveUsers, listPhones };
