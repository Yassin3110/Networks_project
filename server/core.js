// core.js
// The "brain" of the server: checks messages, keeps track of who is online,
// routes a "send" to its recipient, and acknowledges the sender.
//
// This file knows NOTHING about WebSockets or HTTP. Each transport
// (transport-ws.js, later transport-poll.js) turns network data into plain
// JavaScript objects and gives the core a "send function" for each user.
// A send function takes a message object, pushes it to that user's device,
// and returns true if it worked. In Java terms it is like a
// Function<Message, Boolean> the transport hands us.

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

// Turns the text a client sent into a message object. Both transports carry
// the same JSON, so they both use this. Returns null if the text is not a
// JSON object, so a bad message can never crash the server.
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

// Checks a "send" message. Returns a description of the first problem found,
// or null if the message is fine.
function findSendProblem(message) {
  if (message.type !== 'send') {
    return 'Unsupported type: ' + message.type;
  }
  for (const field of ['id', 'from', 'to']) {
    if (!isNonEmptyString(message[field])) {
      return 'Missing or empty field: ' + field;
    }
  }
  if (typeof message.text !== 'string') {
    return 'Missing field: text';
  }
  if (typeof message.timestamp !== 'number') {
    return 'Missing field: timestamp';
  }
  return null;
}

// ---------- Online users ----------

// Handles { type: "hello", from: "<username>" }. Registers the user so
// messages can be routed to them. Replies with an ack or an error through
// sendFunction. Returns the username on success, or null on failure.
function handleHello(message, sendFunction) {
  if (!isNonEmptyString(message.from)) {
    sendFunction(makeError(message.id || null, null, 'hello needs a "from" username'));
    return null;
  }
  registerUser(message.from, sendFunction);
  sendFunction(makeAck(message.id || null, message.from, 'hello ' + message.from));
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

// Pushes a message to a user if they are online. Returns true if it was sent.
function deliverTo(username, message) {
  const sendFunction = onlineUsers.get(username);
  if (sendFunction === undefined) {
    return false;
  }
  return sendFunction(message);
}

// ---------- Main entry point ----------

// Handles one message from a client (already parsed from JSON).
// "reply" is the function used to answer the sender (with an ack or error).
function handleIncoming(message, reply) {
  const problem = findSendProblem(message);
  if (problem !== null) {
    reply(makeError(message.id || null, message.from || null, problem));
    return;
  }

  // The recipient gets a copy of the message with type "deliver".
  const deliverMessage = {
    id: message.id,
    type: 'deliver',
    from: message.from,
    to: message.to,
    text: message.text,
    timestamp: message.timestamp,
  };
  const delivered = deliverTo(message.to, deliverMessage);
  console.log('[core]', message.from, '->', message.to, delivered ? '(delivered)' : '(recipient offline)');

  // Always tell the sender what happened to their message.
  reply(makeAck(message.id, message.from, delivered ? 'delivered' : 'recipient offline'));
}

// "module.exports" lists what other files may use, like "public" in Java.
module.exports = {
  handleIncoming,
  handleHello,
  registerUser,
  unregisterUser,
  deliverTo,
  parseMessage,
  makeError,
};
