(function () {
  const RESEND_AFTER_MS = 5000;
  const MAX_RETRY_MS = 10000;

  let username = null;
  let format = 'json';
  let socket = null;
  let messageListener = () => {};
  let statusListener = () => {};
  const outbox = new Map();
  const seenIds = new Set();
  let retryDelay = 1000;
  let retryTimer = null;
  let counter = 0;
  let attempt = 0; // tries in a row that never connected; 0 after a working connection

  function protocol() {
    return format === 'pipe' ? window.PipeProtocol : window.JsonProtocol;
  }

  function connect(name, chosenFormat) {
    username = name;
    format = chosenFormat === 'pipe' ? 'pipe' : 'json';
    openSocket();
  }

  // send("ali", "hi") sends to one person; send(null, "hi", "Team 4") sends to a
  // group instead (the message then has "group" and no "to").
  function send(to, text, group) {
    const message = { type: 'send', id: makeId(), from: username };
    if (group) {
      message.group = group;
    } else {
      message.to = to;
    }
    message.timestamp = Date.now();
    message.text = text;
    return queue(message);
  }

  // Asks the server to make a group: { type: "create-group", id, from, group,
  // text: "ali,nour", timestamp }. Same outbox as send(): resent until the
  // server acks it (or answers with an error such as "Group already exists").
  function createGroup(name, members) {
    return queue({
      type: 'create-group', id: makeId(), from: username, group: name,
      text: members.join(','), timestamp: Date.now(),
    });
  }

  // Puts a message in the outbox and sends it now if connected. Returns its id.
  function queue(message) {
    outbox.set(message.id, { message: message, sentAt: 0, tries: 0 });
    transmit(message.id);
    return message.id;
  }

  function onMessage(fn) {
    messageListener = fn;
  }

  function onStatus(fn) {
    statusListener = fn;
  }

  function setProtocol(newFormat) {
    format = newFormat === 'pipe' ? 'pipe' : 'json';
    if (username !== null) {
      openSocket();
    }
  }

  function openSocket() {
    clearTimeout(retryTimer);
    if (socket !== null) {
      socket.onclose = null;
      socket.close();
    }
    setStatus('connecting', { attempt: attempt, retryInMs: 0 });
    const s = new WebSocket('ws://' + location.host + '/?format=' + format);
    s.onopen = () => handleOpen(s);
    s.onmessage = (event) => handleIncoming(s, event);
    s.onclose = () => handleClose(s);
    socket = s;
  }

  function handleOpen(s) {
    if (s !== socket) return;
    retryDelay = 1000;
    attempt = 0;
    s.wasOpen = true;
    s.send(protocol().encode({ type: 'hello', id: makeId(), from: username, timestamp: Date.now() }));
    setStatus('online', { attempt: 0, retryInMs: 0 });
    for (const id of outbox.keys()) {
      transmit(id);
    }
  }

  function handleIncoming(s, event) {
    if (s !== socket) return;
    const message = protocol().decode(event.data);
    if (message === null) return;

    // The second argument says how many times we sent it: more than 1 means a
    // resend, so an earlier copy may already have reached the server.
    if (message.type === 'ack' || message.type === 'error') {
      const entry = outbox.get(message.id);
      outbox.delete(message.id);
      messageListener(message, { tries: entry ? entry.tries : 0 });
      return;
    }
    if (message.type === 'deliver') {
      s.send(protocol().encode({ type: 'ack', id: message.id, from: username, timestamp: Date.now() }));
      if (seenIds.has(message.id)) return;
      seenIds.add(message.id);
      messageListener(message);
    }
  }

  // A socket that opened and then dropped is not a failed try; one that never
  // opened is. The status says which try failed and when the next one starts.
  function handleClose(s) {
    if (s !== socket) return;
    attempt = s.wasOpen ? 0 : attempt + 1;
    const retryInMs = retryDelay;
    scheduleReconnect();
    setStatus('offline', { attempt: attempt, retryInMs: retryInMs });
  }

  function scheduleReconnect() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(openSocket, retryDelay);
    retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
  }

  function transmit(id) {
    const entry = outbox.get(id);
    if (entry === undefined || socket === null || socket.readyState !== WebSocket.OPEN) return;
    socket.send(protocol().encode(entry.message));
    entry.sentAt = Date.now();
    entry.tries++;
  }

  function resendStale() {
    const now = Date.now();
    for (const [id, entry] of outbox) {
      if (now - entry.sentAt > RESEND_AFTER_MS) {
        transmit(id);
      }
    }
  }

  function makeId() {
    counter++;
    return username + '-' + Date.now() + '-' + counter;
  }

  // status: "connecting", "online" or "offline".
  // info: { attempt, retryInMs }: failed tries in a row, and the wait before the next try.
  function setStatus(status, info) {
    statusListener(status, info);
  }

  setInterval(resendStale, 1000);
  window.addEventListener('online', () => {
    if (username !== null && (socket === null || socket.readyState !== WebSocket.OPEN)) {
      retryDelay = 1000;
      attempt = 0;
      openSocket();
    }
  });

  window.Net = { connect, send, createGroup, onMessage, onStatus, setProtocol };
})();
