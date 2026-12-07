// transport-poll.js
// Protocol B: HTTP long polling. A thin adapter between plain HTTP requests and core.js.
//
//   POST /send                          body = one JSON message. The response is the ack or error.
//   GET  /poll?user=<name>&after=<id>   returns a JSON list of new messages for <name>.
//
// How long polling works: the phone asks "anything new for me?". If there is,
// we answer at once. If not, we HOLD the request open and answer the moment a
// message arrives, or with an empty list after 25 seconds. Either way the
// phone immediately asks again, so there is almost always one request waiting.
//
// Each polling user has a "mailbox" of messages sent to them. A message stays
// in the mailbox until the phone confirms it received it: the next poll's
// "after" is the id of the last message the phone got, and everything up to
// and including that id is removed. So if a response is lost on the way
// (Wi-Fi drops), the phone simply gets those messages again on its next poll.

const core = require('./core');

const POLL_TIMEOUT_MS = 25000;   // answer with an empty list after 25 seconds
const OFFLINE_AFTER_MS = 30000;  // no poll for 30 seconds -> the user is offline
const SWEEP_MS = 10000;          // how often we look for offline users
const MAX_BODY_BYTES = 64 * 1024; // refuse POST bodies bigger than 64 KB

// username -> that user's polling state:
// { username, waiting, timer, mailbox, lastSeen, send }
//   waiting  = the held response object (res), or null if no request is waiting
//   timer    = the 25-second timeout of the waiting request
//   mailbox  = messages for this user that the phone has not confirmed yet
//   lastSeen = time (ms) of the user's last poll activity
//   send     = the send function we register in core.js for this user
const pollUsers = new Map();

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

// Returns this user's polling state, creating it on their first poll.
function getPollUser(username) {
  let state = pollUsers.get(username);
  if (state === undefined) {
    state = { username: username, waiting: null, timer: null, mailbox: [], lastSeen: Date.now(), send: null };
    // The core calls this to deliver a message to this user.
    state.send = (message) => addToMailbox(state, message);
    pollUsers.set(username, state);
    core.replayPending(username, state.send);
  }
  return state;
}

// Puts a message in the user's mailbox, and answers their waiting request if there is one.
function addToMailbox(state, message) {
  state.mailbox.push(message);
  if (state.waiting !== null) {
    answerPoll(state);
  }
  return true;
}

// Removes the messages the phone already has: everything up to and including lastId.
// If lastId is not in the mailbox, nothing is removed.
function dropSeenMessages(state, lastId) {
  // findIndex returns the position of the first message whose id equals lastId, or -1.
  const index = state.mailbox.findIndex((message) => message.id === lastId);
  if (index !== -1) {
    for (const message of state.mailbox.splice(0, index + 1)) {
      core.confirmDelivered(state.username, message.id);
    }
  }
}

// Answers the waiting request with everything in the mailbox (possibly an empty list).
function answerPoll(state) {
  clearTimeout(state.timer);
  const res = state.waiting;
  state.waiting = null;
  state.timer = null;
  state.lastSeen = Date.now();
  sendJson(res, 200, state.mailbox);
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

// ---------- GET /poll ----------

function handlePoll(res, url) {
  const username = url.searchParams.get('user');
  if (!username) {
    sendJson(res, 400, core.makeError(null, null, 'Missing "user" parameter'));
    return;
  }
  const state = getPollUser(username);
  core.registerUser(username, state.send); // polling = being online
  state.lastSeen = Date.now();

  const after = url.searchParams.get('after');
  if (after) {
    dropSeenMessages(state, after);
  }
  // Only one waiting request per user: if an older one is still held, answer it now.
  if (state.waiting !== null) {
    answerPoll(state);
  }

  state.waiting = res;
  if (state.mailbox.length > 0) {
    answerPoll(state); // messages are already waiting: answer immediately
    return;
  }
  // Nothing yet: hold the request until a message arrives or 25 seconds pass.
  state.timer = setTimeout(() => answerPoll(state), POLL_TIMEOUT_MS);
  res.on('close', () => handlePollClosed(state, res));
}

// ---------- POST /send ----------

function handleSend(req, res) {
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
    core.handleIncoming(message, (reply) => {
      sendJson(res, reply.type === 'error' ? 400 : 200, reply);
    });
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
    handleSend(req, res);
  } else if (url.pathname === '/poll' && req.method === 'GET') {
    handlePoll(res, url);
  } else {
    sendJson(res, 405, core.makeError(null, null, 'Wrong method: use POST /send or GET /poll'));
  }
  return true;
}

// A polling user is online as long as they keep polling. Every SWEEP_MS we
// remove users who have no waiting request and have not polled for OFFLINE_AFTER_MS.
// (Deleting from a Map while looping over it is allowed in JavaScript.)
function removeInactiveUsers() {
  const now = Date.now();
  for (const [username, state] of pollUsers) {
    if (state.waiting === null && now - state.lastSeen > OFFLINE_AFTER_MS) {
      core.unregisterUser(username, state.send);
      pollUsers.delete(username);
    }
  }
}

// Starts the offline check. server.js calls this once at startup.
function start() {
  setInterval(removeInactiveUsers, SWEEP_MS);
}

module.exports = { handleRequest, start };
