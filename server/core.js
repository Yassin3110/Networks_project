// core.js
// The "brain" of the server: checks messages, keeps track of who is online,
// saves each message, routes it to its recipient(s), and acknowledges the sender.
//
// This file knows NOTHING about WebSockets or HTTP. Each transport
// (transport-ws.js, transport-poll.js) turns network data into plain
// JavaScript objects and gives the core a "send function" for each user.
// A send function takes a message object, pushes it to that user's device,
// and returns true if it worked. In Java terms it is like a
// Function<Message, Boolean> the transport hands us.
//
// The core never stores messages itself. It only calls the storage functions
// (saveMessage, fetchAfter, acknowledge, userExists, getGroupMembers, createGroup,
// register, login, getHistory) from M2's database layer, so everything survives a restart.
// Delivery rules (see docs/protocol.md):
// - every message is saved BEFORE it is delivered, so nothing is lost;
// - a message stays "not delivered" until the recipient's phone confirms it;
// - when a phone comes back (hello, or a poll), it gets everything it missed;
// - a message id seen before is not delivered again (answered "duplicate").

// M2's SQLite database (db/server-storage.js), seen through the functions above.
const storage = require('../db/server-storage');
const stats = require('./stats');

// username -> the send functions of that user's devices. One user may be logged in
// on several phones at once (a phone and a laptop), each with its own send function.
// (Java: Map<String, Set<Function<...>>>)
const onlineUsers = new Map();

// ---------- Building messages ----------

// Builds a message that comes from the server itself (an ack or an error).
function makeServerMessage(type, id, to, text) {
  return { id: id, type: type, from: 'server', to: to, text: text, timestamp: Date.now() };
}

function makeAck(id, to, text) {
  return makeServerMessage('ack', id, to, text);
}

function makeError(id, to, text) {
  return makeServerMessage('error', id, to, text);
}

// ---------- Parsing and validation ----------

// Turns JSON text from a client into a message object (used by HTTP POST /send).
// Returns null if the text is not a JSON object, so a bad message can never
// crash the server.
function parseMessage(text) {
  try {
    const value = JSON.parse(text); // throws an exception on bad JSON, like in Java
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      return value;
    }
    return null; // valid JSON, but not an object (e.g. "5" or "[1,2]")
  } catch (err) {
    return null;
  }
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

// Checks the fields of a "send" message. Returns a description of the first
// problem found, or null if the message is fine.
function findSendProblem(message) {
  if (message.type !== 'send') {
    return 'Unsupported type: ' + message.type;
  }
  for (const field of ['id', 'from']) {
    if (!isNonEmptyString(message[field])) {
      return 'Missing or empty field: ' + field;
    }
  }
  // A message goes to ONE user ("to") or to ONE group ("group"), never both.
  if (isNonEmptyString(message.to) === isNonEmptyString(message.group)) {
    return 'Give exactly one of "to" or "group"';
  }
  if (typeof message.text !== 'string') {
    return 'Missing field: text';
  }
  if (typeof message.timestamp !== 'number') {
    return 'Missing field: timestamp';
  }
  return null;
}

// Checks with storage that the recipient (user or group) is valid.
// Returns a description of the problem, or null if it is fine.
function findRecipientProblem(message) {
  if (isNonEmptyString(message.to)) {
    return storage.userExists(message.to) ? null : 'Recipient does not exist';
  }
  const members = storage.getGroupMembers(message.group);
  if (members === null) {
    return 'Group does not exist';
  }
  if (!members.includes(message.from)) {
    return 'You are not a member of this group';
  }
  return null;
}

// ---------- Accounts ----------

// A username may not have spaces at the ends (" bob" and "bob" would look the same)
// and may not contain a comma (commas separate the members of a new group).
function findUsernameProblem(username) {
  if (!isNonEmptyString(username)) {
    return 'Missing or empty field: from';
  }
  if (username !== username.trim() || username.includes(',')) {
    return 'A username may not contain commas or start or end with a space';
  }
  return null;
}

// Handles { type: "register", id, from: "<username>", text: "<password>" }.
// The password goes in "text" so this also works in the pipe format.
// Creating an account does not log in; the phone sends a hello afterwards.
function handleRegister(message, reply) {
  const problem = findUsernameProblem(message.from);
  if (problem !== null) {
    reply(makeError(message.id || null, null, problem));
    return;
  }
  const result = storage.register(message.from, message.text);
  if (!result.ok) {
    reply(makeError(message.id || null, message.from, result.error));
    return;
  }
  console.log('[core] new account:', message.from);
  reply(makeAck(message.id || null, message.from, 'registered'));
}

// Checks the username and password of a hello ("log in") message.
// Returns a description of the problem, or null if the password is right.
function findLoginProblem(message) {
  const problem = findUsernameProblem(message.from);
  if (problem !== null) {
    return problem;
  }
  const result = storage.login(message.from, message.text);
  return result.ok ? null : result.error;
}

// ---------- Online users ----------

// Handles { type: "hello", from: "<username>", text: "<password>" }, i.e. logging in.
// If the password is right, registers the user so messages can be routed to them,
// replies with an ack, then sends every message they missed while offline.
// Returns the username, or null on failure.
function handleHello(message, sendFunction) {
  const problem = findLoginProblem(message);
  if (problem !== null) {
    sendFunction(makeError(message.id || null, null, problem));
    return null;
  }
  registerUser(message.from, sendFunction);
  sendFunction(makeAck(message.id || null, message.from, 'hello ' + message.from));
  for (const missed of storage.fetchAfter(message.from, null)) {
    sendFunction(missed);
  }
  return message.from;
}

// Marks one device of a user as online, reachable through sendFunction.
// A user may have several devices online; each registers its own send function.
// The polling transport calls this on every poll, so we only log changes.
function registerUser(username, sendFunction) {
  let devices = onlineUsers.get(username);
  if (devices === undefined) {
    devices = new Set();
    onlineUsers.set(username, devices);
  }
  if (!devices.has(sendFunction)) {
    devices.add(sendFunction);
    console.log('[core] online:', username, '| devices:', devices.size, '| users online:', onlineUsers.size);
  }
}

// Removes ONE device of a user (the one with this send function). The user stays
// online while another device is still connected. A phone that reconnects
// registers its new send function first, so removing the old one later is safe.
function unregisterUser(username, sendFunction) {
  const devices = onlineUsers.get(username);
  if (devices === undefined || !devices.delete(sendFunction)) {
    return;
  }
  if (devices.size === 0) {
    onlineUsers.delete(username);
  }
  console.log('[core] offline:', username, '| devices left:', devices.size, '| users online:', onlineUsers.size);
}

// For the live stats: how many users are online (a user with two devices counts once).
function countOnlineUsers() {
  return onlineUsers.size;
}

// Pushes a message to every online device of a user. Returns true if at least
// one device took it (the others get it from storage or history later).
function deliverTo(username, message) {
  const devices = onlineUsers.get(username);
  if (devices === undefined) {
    return false;
  }
  let delivered = false;
  // A copy of the set: a send function may close its connection and unregister.
  for (const sendFunction of Array.from(devices)) {
    if (sendFunction(message)) {
      delivered = true;
    }
  }
  return delivered;
}

// ---------- Delivery receipts ----------

// The recipient's phone confirmed message "id". Marks it delivered and, if that
// changed anything, tells the original sender on every device that is online:
//   { type: "ack", id, from: "server", to: <sender>, text: "delivered" }        one-to-one
//   { ..., text: "delivered 2 of 3" }   a group: 2 of the 3 other members have it now
// A repeated ack (already marked) sends nothing.
function acknowledge(username, id) {
  const result = storage.acknowledge(username, id);
  if (result === null) {
    return;
  }
  const text = result.group === undefined
    ? 'delivered'
    : 'delivered ' + result.acked + ' of ' + result.total;
  deliverTo(result.sender, makeAck(id, result.sender, text));
}

// Used by HTTP polling. The phone says "the last message I got was lastId".
// So lastId and every older message are now delivered; mark them (which sends
// the receipts), then return every message the phone still has not confirmed.
// lastId may also be the id of a receipt (one of the user's own messages), which
// is not in the list: then nothing is marked, and the list comes again, so the
// phone's next "after" names a real delivery. The phone ignores ids it already has.
function fetchForPoll(username, lastId) {
  const notDelivered = storage.fetchAfter(username, null);
  const index = notDelivered.findIndex((message) => message.id === lastId); // -1 if not there
  for (let i = 0; i <= index; i++) {
    acknowledge(username, notDelivered[i].id);
  }
  return notDelivered.slice(index + 1);
}

// ---------- Main entry point ----------

// Handles one message from a client (already decoded).
// "reply" is the function used to answer the sender (with an ack or error).
function handleIncoming(message, reply) {
  // A phone confirms it received a message: { type: "ack", id, from }. No reply
  // to that phone; the message's sender gets a receipt (see acknowledge).
  if (message.type === 'ack') {
    if (isNonEmptyString(message.id) && isNonEmptyString(message.from)) {
      acknowledge(message.from, message.id);
    }
    return;
  }

  if (message.type === 'create-group') {
    handleCreateGroup(message, reply);
    return;
  }

  if (message.type === 'history') {
    handleHistory(message, reply);
    return;
  }

  const problem = findSendProblem(message) || findRecipientProblem(message);
  if (problem !== null) {
    reply(makeError(message.id || null, message.from || null, problem));
    return;
  }

  // The recipients get a copy with type "deliver". Exactly one of to/group is set;
  // the other is undefined, and undefined fields are simply left out.
  const deliverMessage = {
    id: message.id,
    type: 'deliver',
    from: message.from,
    to: message.to,
    group: message.group,
    text: message.text,
    timestamp: message.timestamp,
  };
  saveAndDeliver(deliverMessage, reply);
}

// Saves a "deliver" message, pushes it to every online recipient, and acks the sender.
function saveAndDeliver(message, reply) {
  // Save first, so the message survives even if delivery fails.
  const saved = storage.saveMessage(message);
  if (!saved.ok) {
    reply(makeError(message.id, message.from, saved.error));
    return;
  }
  if (!saved.isNew) {
    reply(makeAck(message.id, message.from, 'duplicate')); // a resend: already handled
    return;
  }
  stats.countMessage(); // only new messages count, not resends

  // Push to every recipient who is online. Offline ones get it later from storage.
  let allDelivered = true;
  for (const recipient of saved.recipients) {
    if (!deliverTo(recipient, message)) {
      allDelivered = false;
    }
  }
  const target = message.to || 'group ' + message.group;
  console.log('[core]', message.from, '->', target, allDelivered ? '(delivered)' : '(queued)');

  // Always tell the sender what happened: "delivered" if every recipient got it
  // now, "queued" if at least one will get it when they come back online.
  reply(makeAck(message.id, message.from, allDelivered ? 'delivered' : 'queued'));
}

// ---------- Creating a group ----------

// Reads the member list from "text" ("bob, carol") and adds the creator.
// A Set removes names given twice. Returns an array of usernames.
function parseMembers(message) {
  const names = message.text.split(',').map((name) => name.trim()).filter(isNonEmptyString);
  return Array.from(new Set([message.from].concat(names)));
}

// Checks a create-group message. Returns a description of the problem, or null.
function findCreateGroupProblem(message) {
  for (const field of ['id', 'from', 'group', 'text']) {
    if (!isNonEmptyString(message[field])) {
      return 'Missing or empty field: ' + field;
    }
  }
  if (typeof message.timestamp !== 'number') {
    return 'Missing field: timestamp';
  }
  if (storage.getGroupMembers(message.group) !== null) {
    return 'Group already exists';
  }
  const members = parseMembers(message);
  if (members.length < 2) {
    return 'A group needs at least one other member';
  }
  for (const member of members) {
    if (!storage.userExists(member)) {
      return 'User does not exist: ' + member;
    }
  }
  return null;
}

// Handles { type: "create-group", id, from, group: "<name>", text: "bob,carol" }.
// The members go in "text", separated by commas, so this works in both the
// JSON and the pipe format. Every member is then told through a normal group
// message, so members who are offline right now still learn about the group.
function handleCreateGroup(message, reply) {
  // A resend of a create-group this sender already made (its first ack was lost):
  // answer "duplicate" like any resent message, before "Group already exists".
  if (isNonEmptyString(message.id) && isNonEmptyString(message.from)
      && storage.messageSender(message.id) === message.from) {
    reply(makeAck(message.id, message.from, 'duplicate'));
    return;
  }
  const problem = findCreateGroupProblem(message);
  if (problem !== null) {
    reply(makeError(message.id || null, message.from || null, problem));
    return;
  }
  const members = parseMembers(message);
  storage.createGroup(message.group, members);
  console.log('[core] group created:', message.group, '| members:', members.join(', '));

  saveAndDeliver({
    id: message.id,
    type: 'deliver',
    from: message.from,
    group: message.group,
    text: message.from + ' created the group with ' + members.join(', '),
    timestamp: message.timestamp,
  }, reply);
}

// ---------- Chat history ----------

// Handles { type: "history", id, from, to: "<contact>" } or { ..., group: "<group>" },
// or with neither: the newest 200 messages of ALL the user's chats (each with "to" or "group").
// Used when a user logs in on a second phone: it asks for its past messages.
// The answer is ONE message of type "history" whose text is a JSON list of the
// messages, oldest first, so it fits in one reply in both formats and transports.
function handleHistory(message, reply) {
  if (isNonEmptyString(message.to) && isNonEmptyString(message.group)) {
    reply(makeError(message.id || null, message.from || null, 'Give at most one of "to" or "group"'));
    return;
  }
  const messages = storage.getHistory(message.from, {
    contact: message.to || null,
    group: message.group || null,
    limit: 200,
  });
  reply(makeServerMessage('history', message.id || null, message.from, JSON.stringify(messages)));
}

// "module.exports" lists what other files may use, like "public" in Java.
module.exports = {
  handleIncoming,
  handleRegister,
  findLoginProblem,
  handleHello,
  registerUser,
  unregisterUser,
  countOnlineUsers,
  fetchForPoll,
  parseMessage,
  makeAck,
  makeError,
};
