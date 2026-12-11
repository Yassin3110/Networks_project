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
  // Transport: "ws" = WebSocket (protocol A), "poll" = HTTP long polling (protocol B, JSON only).
  let transport = 'ws';
  let token = null;         // long polling: the login token from the hello ack
  let lastId = null;        // long polling: id of the newest message received ("after=")
  let pollAbort = null;     // long polling: cancels the request the server is holding
  let pollWasOnline = false; // long polling: this try got in, so a drop is not a failed try
  let session = 0;          // goes up on every (re)start, so an old poll loop knows to quit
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
  // options.transport: "ws" (default) or "poll".
  function connect(name, chosenFormat, secret, options) {
    username = name;
    password = secret;
    registerFirst = !!(options && options.register);
    transport = options && options.transport === 'poll' ? 'poll' : 'ws';
    stopped = false;
    format = chosenFormat === 'pipe' && transport === 'ws' ? 'pipe' : 'json';
    reconnect();
  }

  // Connects again now, over the current transport.
  function reconnect() {
    if (transport === 'poll') {
      startPoll();
    } else {
      openSocket();
    }
  }

  // Switches between WebSocket and long polling. Long polling sends JSON only.
  // Messages waiting for an ack are resent over the new transport.
  function setTransport(newTransport) {
    const next = newTransport === 'poll' ? 'poll' : 'ws';
    if (next === transport) return;
    closeAll();
    transport = next;
    if (transport === 'poll') format = 'json';
    if (username !== null) reconnect();
  }

  // Stops for good (wrong password, account taken): closes the socket, no retries.
  function stop() {
    stopped = true;
    closeAll();
  }

  // Closes the socket and cancels any poll, without reconnecting.
  function closeAll() {
    session++;
    loggedIn = false;
    clearTimeout(retryTimer);
    if (socket !== null) {
      socket.onclose = null;
      socket.close();
      socket = null;
    }
    if (pollAbort !== null) {
      pollAbort.abort();
      pollAbort = null;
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
    format = newFormat === 'pipe' && transport === 'ws' ? 'pipe' : 'json';
    if (username !== null) {
      reconnect();
    }
  }

  function openSocket() {
    if (stopped) return;
    closeAll();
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

    // WebSocket confirms each delivered message with an ack (long polling uses "after=").
    if (message.type === 'deliver') {
      s.send(protocol().encode({ type: 'ack', id: message.id, from: username, timestamp: Date.now() }));
    }
    handleMessage(message, s);
  }

  // One message from the server, over either transport. s is the socket (WebSocket only).
  function handleMessage(message, s) {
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
    // The second argument says how many times we sent it: more than 1 means a
    // resend, so an earlier copy may already have reached the server.
    if (message.type === 'ack' || message.type === 'error' || message.type === 'history') {
      const entry = outbox.get(message.id);
      outbox.delete(message.id);
      messageListener(message, { kind: message.type, tries: entry ? entry.tries : 0 });
      return;
    }
    if (message.type === 'deliver') {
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
    retryTimer = setTimeout(reconnect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, MAX_RETRY_MS);
  }

  function transmit(id) {
    const entry = outbox.get(id);
    if (entry === undefined || !loggedIn) return;
    if (transport === 'poll') {
      transmitPost(id, entry);
      return;
    }
    if (socket === null || socket.readyState !== WebSocket.OPEN) return;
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

  // ---------- Long polling (protocol B) ----------
  // POST /send carries what we send, and its response is the server's answer.
  // GET /poll is held open by the server until a message arrives (or 25 s pass).

  // Sends one message with POST /send. Resolves with the server's answer
  // (ack, error or history); rejects on a network failure or a 401.
  async function post(message, withToken) {
    const url = '/send' + (withToken ? '?token=' + encodeURIComponent(token) : '');
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(message),
      cache: 'no-store',
    });
    if (response.status === 401) {
      const error = new Error('401');
      error.unauthorized = true;
      throw error;
    }
    return response.json();
  }

  // Sends one outbox message by POST. A lost request stays in the outbox and
  // is resent by resendStale; a 401 means the server forgot our token.
  function transmitPost(id, entry) {
    entry.sentAt = Date.now();
    entry.tries++;
    post(entry.message, true)
      .then((answer) => handleMessage(answer, null))
      .catch((err) => {
        if (err.unauthorized) relogin();
      });
  }

  // Logs in over HTTP (register first for a new account), then starts polling.
  async function startPoll() {
    if (stopped) return;
    closeAll();
    const mySession = session;
    pollWasOnline = false;
    setStatus('connecting', { attempt: attempt, retryInMs: 0 });
    try {
      if (registerFirst) {
        const registerId = makeId();
        const reply = await post({ type: 'register', id: registerId, from: username, timestamp: Date.now(), text: password }, false);
        if (mySession !== session) return;
        if (reply.type === 'error') {
          stop();
        } else {
          registerFirst = false;
        }
        messageListener(reply, { kind: 'register', tries: 1 });
        if (stopped) return;
      }
      const helloAt = Date.now();
      const reply = await post({ type: 'hello', id: makeId(), from: username, timestamp: helloAt, text: password }, false);
      if (mySession !== session) return;
      if (reply.type === 'error') {
        stop(); // a wrong password will not fix itself by retrying
        messageListener(reply, { kind: 'hello', tries: 1 });
        return;
      }
      token = reply.token;
      loggedIn = true;
      pollWasOnline = true;
      retryDelay = 1000;
      attempt = 0;
      // since: when the hello left, so the app can measure the round trip.
      setStatus('online', { attempt: 0, retryInMs: 0, since: helloAt });
      messageListener(reply, { kind: 'hello', tries: 1 });
      for (const id of outbox.keys()) {
        transmit(id);
      }
      pollLoop(mySession);
    } catch (err) {
      if (mySession === session) pollFailed();
    }
  }

  // Asks "anything new?" again and again. The server answers at once if
  // something waits, otherwise holds the request. "after" tells the server
  // which messages we already have, so it can mark them delivered.
  async function pollLoop(mySession) {
    while (mySession === session && !stopped) {
      pollAbort = new AbortController();
      let list;
      try {
        const url = '/poll?user=' + encodeURIComponent(username)
          + (lastId !== null ? '&after=' + encodeURIComponent(lastId) : '')
          + '&token=' + encodeURIComponent(token);
        const response = await fetch(url, { cache: 'no-store', signal: pollAbort.signal });
        if (mySession !== session) return;
        if (response.status === 401) {
          relogin();
          return;
        }
        if (!response.ok) throw new Error('HTTP ' + response.status);
        list = await response.json();
      } catch (err) {
        if (mySession === session) pollFailed();
        return;
      }
      if (mySession !== session) return;
      for (const message of Array.isArray(list) ? list : []) {
        if (typeof message.id === 'string') lastId = message.id;
        handleMessage(message, null);
      }
    }
  }

  // The server forgot our token (it restarted): log in again with the password
  // in memory. If the password no longer works, the hello error reaches the app.
  function relogin() {
    if (!loggedIn || transport !== 'poll') return; // already logging in again
    startPoll();
  }

  // A request failed (no network, server down): wait, then log in again.
  function pollFailed() {
    const wasOnline = pollWasOnline;
    closeAll();
    attempt = wasOnline ? 0 : attempt + 1;
    const retryInMs = retryDelay;
    scheduleReconnect();
    setStatus('offline', { attempt: attempt, retryInMs: retryInMs });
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
    const down = transport === 'poll' ? !loggedIn : (socket === null || socket.readyState !== WebSocket.OPEN);
    if (username !== null && !stopped && down) {
      retryDelay = 1000;
      attempt = 0;
      reconnect();
    }
  });

  window.Net = { connect, stop, reconnect, send, createGroup, history, onMessage, onStatus, setProtocol, setTransport };
})();
