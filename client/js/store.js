// store.js
// Keeps the chat logs on the phone: one conversation per contact, each with
// its list of messages. Saved in the browser's localStorage so the logs
// survive a page reload or the phone going offline.
//
// It knows NOTHING about the network or the screen. app.js calls it, like a
// plain Java class with a private HashMap and a few public methods.
//
// Data layout (saved as one JSON string under the key "chat:<my username>",
// so two people using the same phone never see each other's chats):
//   conversations = {
//     "ali": { key: "ali", unread: 2, messages: [ message, message, ... ] },
//     ...
//   }
//   message = { id, from, to, text, timestamp, mine, status, reason, format, sentAt, ackedAt }
//     mine    true if I sent it
//     format  only for my messages: "json" or "pipe", the format it was sent in
//     sentAt  only for my messages: when I tapped Send (ms)
//     ackedAt only for my messages: when the server's ack arrived (ms), for the trip sheet
//     status  only for my messages:
//               "sending"   waiting for the server's ack (net.js resends every 5 s)
//               "sent"      the server stored it; the recipient is offline
//               "delivered" the server pushed it to the recipient's phone
//               "failed"    the server rejected it, or it was never confirmed
//     reason  why it failed (shown to the user)

(function () {
  let storageKey = null;      // "chat:<username>", set by load()
  let conversations = {};     // key -> conversation   (Java: Map<String, Conversation>)
  let idToKey = {};           // message id -> conversation key, to find a message fast

  // ---------- Saving and loading ----------

  // Loads this user's saved chats. Call once after login.
  function load(username) {
    storageKey = 'chat:' + username;
    conversations = {};
    idToKey = {};
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved !== null) {
        conversations = JSON.parse(saved);
      }
    } catch (err) {
      conversations = {}; // storage blocked or corrupted: start empty instead of crashing
    }
    for (const key of Object.keys(conversations)) {
      for (const message of conversations[key].messages) {
        idToKey[message.id] = key;
        // A message still "sending" from a previous visit was lost when the page
        // closed (net.js keeps its resend queue in memory only), so mark it failed.
        // The user can tap it to send it again.
        if (message.mine && message.status === 'sending') {
          message.status = 'failed';
          message.reason = 'The page closed before the server confirmed it.';
        }
      }
    }
    save();
  }

  // Demo mode: uses the given conversations and keeps them in memory only
  // (save() does nothing while storageKey is null).
  function loadMemory(data) {
    storageKey = null;
    conversations = data;
    idToKey = {};
    for (const key of Object.keys(conversations)) {
      for (const message of conversations[key].messages) {
        idToKey[message.id] = key;
      }
    }
  }

  function save() {
    if (storageKey === null) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(conversations));
    } catch (err) {
      // Storage full or blocked (e.g. private browsing). The chat still works,
      // it just won't survive a reload.
    }
  }

  // ---------- Conversations ----------

  // ---------- Keys ----------
  // A chat with a person is kept under their username ("ali"); a group under
  // "group:" + its name ("group:Team 4"). Usernames cannot contain ":", so a
  // group called "ali" never mixes with the chat with ali.
  const GROUP_PREFIX = 'group:';

  function groupKey(name) {
    return GROUP_PREFIX + name;
  }

  function isGroupKey(key) {
    return typeof key === 'string' && key.startsWith(GROUP_PREFIX);
  }

  // What to show for a chat: the person's name, or the group's name.
  function titleOf(key) {
    return isGroupKey(key) ? key.slice(GROUP_PREFIX.length) : key;
  }

  // The key of the chat a message from the server belongs to.
  function keyOf(message) {
    return message.group ? groupKey(message.group) : message.from;
  }

  // Returns the conversation with this contact or group, creating an empty one if needed.
  function ensureConversation(key) {
    if (conversations[key] === undefined) {
      conversations[key] = { key: key, unread: 0, messages: [] };
      if (isGroupKey(key)) conversations[key].group = true;
      save();
    }
    return conversations[key];
  }

  // Conversations with the newest activity first (for the chat list).
  // A brand-new chat with no messages yet goes to the top.
  function listConversations() {
    const list = Object.values(conversations);
    list.sort((a, b) => lastActivity(b) - lastActivity(a));
    return list;
  }

  function lastActivity(conversation) {
    const messages = conversation.messages;
    if (messages.length === 0) return Number.MAX_SAFE_INTEGER;
    return messages[messages.length - 1].timestamp;
  }

  function getMessages(key) {
    return conversations[key] ? conversations[key].messages : [];
  }

  function markRead(key) {
    if (conversations[key] && conversations[key].unread !== 0) {
      conversations[key].unread = 0;
      save();
    }
  }

  // ---------- Messages ----------

  function hasMessage(id) {
    return idToKey[id] !== undefined;
  }

  // Records a message I just sent to the chat with this key. Its status starts as "sending".
  function addOutgoing(id, key, text, timestamp, format) {
    const message = {
      id: id, from: null, text: text, timestamp: timestamp, mine: true, status: 'sending',
      format: format, sentAt: timestamp,
    };
    if (isGroupKey(key)) message.group = titleOf(key);
    else message.to = key;
    ensureConversation(key).messages.push(message);
    idToKey[id] = key;
    save();
    return message;
  }

  // Records a message someone sent me. Returns false (and stores nothing) if
  // this id is already stored: a second safety net against duplicates,
  // on top of the one in net.js, which forgets its ids on a page reload.
  // A group message goes to the group's chat, not to the sender's own chat.
  // "extra" holds more fields to keep, such as { system: true } for "created the group".
  function addIncoming(message, isOpen, extra) {
    if (hasMessage(message.id)) return false;
    const key = keyOf(message);
    const conversation = ensureConversation(key);
    conversation.messages.push(Object.assign({
      id: message.id,
      from: message.from,
      to: message.to,
      group: message.group,
      text: message.text,
      timestamp: message.timestamp,
      mine: false,
    }, extra || {}));
    if (!isOpen) {
      conversation.unread++;
    }
    idToKey[message.id] = key;
    save();
    return true;
  }

  // Changes the status of one of my messages. Returns that message, or null
  // if the id is not one of my messages (e.g. the ack of a "hello").
  // "extra" holds more fields to set, such as { ackedAt: 1765309387152 }.
  function updateStatus(id, status, reason, extra) {
    const message = findMessage(id);
    if (message === null || !message.mine) return null;
    message.status = status;
    message.reason = reason || null;
    Object.assign(message, extra || {});
    save();
    return message;
  }

  // Deletes one message (used before resending a failed one under a new id).
  function removeMessage(id) {
    const key = idToKey[id];
    if (key === undefined) return;
    const messages = conversations[key].messages;
    const index = messages.findIndex((m) => m.id === id);
    if (index !== -1) messages.splice(index, 1);
    delete idToKey[id];
    save();
  }

  function findMessage(id) {
    const key = idToKey[id];
    if (key === undefined) return null;
    return conversations[key].messages.find((m) => m.id === id) || null;
  }

  // Adds the messages of a "history" answer that this phone does not have yet
  // (matched by id), then puts the chat back in time order. Returns how many were new.
  function mergeHistory(key, messages) {
    const conversation = ensureConversation(key);
    let added = 0;
    for (const message of messages) {
      if (hasMessage(message.id)) continue;
      conversation.messages.push(message);
      idToKey[message.id] = key;
      added++;
    }
    if (added > 0) {
      conversation.messages.sort((a, b) => a.timestamp - b.timestamp);
      save();
    }
    return added;
  }

  // Remembers who made a group and who is in it (read from the "created the group" message).
  function setGroupInfo(key, createdBy, members) {
    const conversation = ensureConversation(key);
    conversation.createdBy = createdBy;
    conversation.members = members;
    save();
  }

  window.ChatStore = {
    mergeHistory,
    setGroupInfo,
    groupKey,
    isGroupKey,
    titleOf,
    keyOf,
    load,
    loadMemory,
    ensureConversation,
    listConversations,
    getMessages,
    markRead,
    hasMessage,
    addOutgoing,
    addIncoming,
    updateStatus,
    removeMessage,
    findMessage,
  };
})();
