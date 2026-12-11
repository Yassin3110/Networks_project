(function () {
  const RESEND_AFTER_MS = 5000;
  const MAX_RETRY_MS = 10000;

  let username = null;
  let password = null;      // kept in memory only, sent in every hello ("log in")
  let registerFirst = false; // Create account: send "register" and wait for its ack before the hello
  let helloId = null;       // id of the hello (or register) waiting for its answer
  let loggedIn = false;     // true once the server acked our hello on this connection
  let stopped = false;      // true after a wrong password: no more reconnecting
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

  // connect("alice", "json", "password123") logs in. options.register = true
  // first creates the account (Create account), then logs in.
  function connect(name, chosenFormat, secret, options) {
    username = name;
    password = secret;
    registerFirst = !!(options && options.register);
    stopped = false;
    format = chosenFormat === 'pipe' ? 'pipe' : 'json';
    openSocket();
  }

  // Stops for good (wrong password, account taken): closes the socket, no retries.
  function stop() {
    stopped = true;
    loggedIn = false;
    clearTimeout(retryTimer);
    if (socket !== null) {
      socket.onclose = null;
      socket.close();
      socket = null;
    }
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

  // Asks the server for a chat's past messages: history("bob") or history(null, "Team 4").
  // The answer comes to onMessage as one message of type "history" (info.kind "history").
  function history(to, group) {
    const message = { type: 'history', id: makeId(), from: username };
    if (group) {
      message.group = group;
    } else {
      message.to = to;
    }
    message.timestamp = Date.now();
    return queue(message);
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
    if (stopped) return;
    clearTimeout(retryTimer);
    loggedIn = false;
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
    if (registerFirst) {
      sendAuth(s, 'register');
    } else {
      sendAuth(s, 'hello');
    }
    setStatus('online', { attempt: 0, retryInMs: 0 });
    // The outbox waits for the hello ack: before it the server refuses everything.
  }

  // Sends "register" or "hello" ("log in") with the password in text.
  function sendAuth(s, type) {
    helloId = makeId();
    s.send(protocol().encode({ type: type, id: helloId, from: username, timestamp: Date.now(), text: password }));
  }

  function handleIncoming(s, event) {
    if (s !== socket) return;
    const message = protocol().decode(event.data);
    if (message === null) return;

    // The second argument says how many times we sent it: more than 1 means a
    // resend, so an earlier copy may already have reached the server.
    // The answer to our register or hello. info.kind says which.
    if ((message.type === 'ack' || message.type === 'error') && message.id === helloId && helloId !== null) {
      const kind = registerFirst ? 'register' : 'hello';
      helloId = null;
      if (message.type === 'error') {
        stop(); // a wrong password or a taken name will not fix itself by retrying
      } else if (kind === 'register') {
        registerFirst = false; // the account exists now; from here on, only log in
        sendAuth(s, 'hello');
      } else {
        loggedIn = true;
        for (const id of outbox.keys()) {
          transmit(id);
        }
      }
      messageListener(message, { kind: kind, tries: 1 });
      return;
    }
    if (message.type === 'ack' || message.type === 'error' || message.type === 'history') {
      const entry = outbox.get(message.id);
      outbox.delete(message.id);
      messageListener(message, { kind: message.type, tries: entry ? entry.tries : 0 });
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
    if (s !== socket || stopped) return;
    loggedIn = false;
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
    if (entry === undefined || !loggedIn || socket === null || socket.readyState !== WebSocket.OPEN) return;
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
    if (username !== null && !stopped && (socket === null || socket.readyState !== WebSocket.OPEN)) {
      retryDelay = 1000;
      attempt = 0;
      openSocket();
    }
  });

  window.Net = { connect, stop, send, createGroup, history, onMessage, onStatus, setProtocol };
})();
