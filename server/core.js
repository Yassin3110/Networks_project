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
// (saveMessage, fetchAfter, markDelivered, userExists, getGroupMembers, createGroup).
// Delivery rules (see docs/protocol.md):
// - every message is saved BEFORE it is delivered, so nothing is lost;
// - a message stays "not delivered" until the recipient's phone confirms it;
// - when a phone comes back (hello, or a poll), it gets everything it missed;
// - a message id seen before is not delivered again (answered "duplicate").

// To switch to M2's database, change only this line.
const storage = require('./storage-stub');
const stats = require('./stats');

// username -> that user's send function.  (Java: Map<String, Function<...>>)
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

// ---------- Online users ----------

// Handles { type: "hello", from: "<username>" }. Registers the user so
// messages can be routed to them, replies with an ack, then sends every
// message they missed while offline. Returns the username, or null on failure.
function handleHello(message, sendFunction) {
  if (!isNonEmptyString(message.from)) {
    sendFunction(makeError(message.id || null, null, 'hello needs a "from" username'));
    return null;
  }
  registerUser(message.from, sendFunction);
  sendFunction(makeAck(message.id || null, message.from, 'hello ' + message.from));
  for (const missed of storage.fetchAfter(message.from, null)) {
    sendFunction(missed);
  }
  return message.from;
}

// Marks a user as online, reachable through sendFunction. If the same name
// was already online (e.g. the phone reconnected), the newest one replaces it.
// The polling transport calls this on every poll, so we only log changes.
function registerUser(username, sendFunction) {
  if (onlineUsers.get(username) !== sendFunction) {
    onlineUsers.set(username, sendFunction);
    console.log('[core] online:', username, '| users online:', onlineUsers.size);
  }
}

// Removes a user, but only if sendFunction is still the one registered.
// This matters when a phone reconnects: the OLD connection may close after
// the NEW one said hello, and we must not remove the new one by mistake.
function unregisterUser(username, sendFunction) {
  if (onlineUsers.get(username) === sendFunction) {
    onlineUsers.delete(username);
    console.log('[core] offline:', username, '| users online:', onlineUsers.size);
  }
}

// For the live stats: how many users are online, on WebSocket or polling.
function countOnlineUsers() {
  return onlineUsers.size;
}

// Pushes a message to a user if they are online. Returns true if it was sent.
function deliverTo(username, message) {
  const sendFunction = onlineUsers.get(username);
  if (sendFunction === undefined) {
    return false;
  }
  return sendFunction(message);
}

// Used by HTTP polling. The phone says "the last message I got was lastId".
// So lastId and every older message are now delivered; mark them, then
// return the messages the phone still has not got.
function fetchForPoll(username, lastId) {
  const notDelivered = storage.fetchAfter(username, null);
  const index = notDelivered.findIndex((message) => message.id === lastId); // -1 if not there
  for (let i = 0; i <= index; i++) {
    storage.markDelivered(username, notDelivered[i].id);
  }
  return storage.fetchAfter(username, lastId);
}

// ---------- Main entry point ----------

// Handles one message from a client (already decoded).
// "reply" is the function used to answer the sender (with an ack or error).
function handleIncoming(message, reply) {
  // A phone confirms it received a message: { type: "ack", id, from }. No reply.
  if (message.type === 'ack') {
    if (isNonEmptyString(message.id) && isNonEmptyString(message.from)) {
      storage.markDelivered(message.from, message.id);
    }
    return;
  }

  if (message.type === 'create-group') {
    handleCreateGroup(message, reply);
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

// "module.exports" lists what other files may use, like "public" in Java.
module.exports = {
  handleIncoming,
  handleHello,
  registerUser,
  unregisterUser,
  countOnlineUsers,
  fetchForPoll,
  parseMessage,
  makeError,
};
