// storage-stub.js
// In-memory storage, used until M2's SQLite storage is connected.
// core.js talks to storage ONLY through these functions, so M2's module
// can replace this file without any change to the core:
//
//   saveMessage(msg)                 store a message for each of its recipients
//   fetchAfter(user, lastId)         messages for user, after lastId, not yet delivered
//   markDelivered(user, messageId)   the user's phone confirmed it got this message
//   userExists(user)                 can we send to this user?
//   getGroupMembers(groupId)         list of usernames in a group, or null
//   createGroup(groupId, members)    make a new group (added for the group chat feature)
//
// Everything is lost when the server stops; that is the job of the real database.
// Like a Java class with only static fields and methods.

// username -> that user's inbox: every message sent to them, oldest first.
// Each entry is { message, delivered }.  (Java: Map<String, List<Entry>>)
const inboxes = new Map();

// message id -> username of its sender. Used to spot a message sent twice.
const savedIds = new Map();

// group name -> array of member usernames.  (Java: Map<String, List<String>>)
const groups = new Map();

// Returns a user's inbox list, creating an empty one the first time.
function getInbox(user) {
  if (!inboxes.has(user)) {
    inboxes.set(user, []);
  }
  return inboxes.get(user);
}

// Stores a message for every recipient ("to" = one user, "group" = its members
// except the sender). Returns:
//   { ok: true, isNew: true,  recipients: [...] }  a new message
//   { ok: true, isNew: false, recipients: [] }     this id was already saved (a resend)
//   { ok: false, error: '...' }                    this id belongs to another sender
function saveMessage(msg) {
  if (savedIds.has(msg.id)) {
    if (savedIds.get(msg.id) !== msg.from) {
      return { ok: false, error: 'id already used by another user' };
    }
    return { ok: true, isNew: false, recipients: [] };
  }
  savedIds.set(msg.id, msg.from);

  let recipients = [msg.to];
  if (msg.group !== undefined) {
    const members = getGroupMembers(msg.group) || [];
    recipients = members.filter((name) => name !== msg.from); // everyone but the sender
  }
  for (const user of recipients) {
    getInbox(user).push({ message: msg, delivered: false });
  }
  return { ok: true, isNew: true, recipients: recipients };
}

// Returns the user's NOT yet delivered messages that come after lastId in their
// inbox, oldest first. If lastId is null or unknown, starts from the beginning.
function fetchAfter(user, lastId) {
  const inbox = inboxes.get(user) || [];
  // findIndex gives the position of the entry with that id, or -1 if none.
  const start = inbox.findIndex((entry) => entry.message.id === lastId) + 1;
  const result = [];
  for (const entry of inbox.slice(start)) {
    if (!entry.delivered) {
      result.push(entry.message);
    }
  }
  return result;
}

// Marks one message as received by the user's phone. Returns true if found.
function markDelivered(user, messageId) {
  for (const entry of inboxes.get(user) || []) {
    if (entry.message.id === messageId) {
      entry.delivered = true;
      return true;
    }
  }
  return false;
}

// The stub has no accounts, so any non-empty name is a valid user.
// M2's database checks its users table instead.
function userExists(user) {
  return typeof user === 'string' && user.length > 0;
}

// Returns the usernames in a group, or null if there is no such group.
function getGroupMembers(groupId) {
  return groups.get(groupId) || null;
}

// Stores a new group. core.js has already checked the name is free and the members exist.
function createGroup(groupId, members) {
  groups.set(groupId, members);
}

module.exports = { saveMessage, fetchAfter, markDelivered, userExists, getGroupMembers, createGroup };
