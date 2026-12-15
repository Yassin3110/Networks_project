// app.js
// The lamma phone app: draws the screens and connects them to the network
// layer (net.js -> window.Net) and the chat logs (store.js -> window.ChatStore).
//
// Flow of one message:
//   I type and tap Send -> Net.send(to, text) returns the message id
//     -> ChatStore.addOutgoing(...) saves it as "sending" -> bubble drawn with ◷
//   Server answers with an ack -> Net calls handleNetMessage(ack)
//     -> status becomes "sent" ✓ (queued) or "delivered" ✓✓ -> the bubble's ticks change
//   Someone messages me -> Net acks it to the server and calls handleNetMessage(deliver)
//     -> ChatStore.addIncoming(...) -> bubble drawn, or unread badge in the chat list
//
// Like Java Swing: we look up the elements once, attach listeners
// (similar to addActionListener), and re-draw parts of the page when data changes.
//
// Demo mode (/?demo=1, see demo.js): the same functions draw the design's demo
// data; nothing connects to the server and nothing is saved on the phone.

(function () {
  const SESSION_KEY = 'chat:session';            // remembers who is logged in on this phone
  const TIP_KEY = 'lamma:tipSeen';               // "Tap a message to see its trip" was dismissed
  const NAME_PATTERN = /^[A-Za-z0-9_.-]{1,20}$/;  // allowed usernames
  const TOAST_MS = 3500;
  const BANNER_MS = 4000;                        // the glass banner at the top stays this long
  const CAUGHT_UP_MS = 6000;                     // "Back online. ..." stays this long
  const REPLAY_WINDOW_MS = 800;                  // after the hello ack, the server's replay arrives within this
  const SHORT_DROP_MS = 1500;                    // a drop shorter than this shows no banner
  const MAX_RETRY_MS = 10000;                    // net.js waits at most this long between tries
  const PAUSE_MS = 2 * 60 * 1000;                // a gap this long starts a new burst of messages
  const FORMAT_NAMES = { json: 'JSON', pipe: 'Pipe' };

  const DEMO = window.Demo;       // demo data, or null for the real app
  const FEATURES = window.FEATURES;
  const make = Util.make;

  // ---------- Elements (looked up once) ----------

  const $ = (id) => document.getElementById(id); // short helper, like a static method

  const screens = { login: $('login-screen'), list: $('list-screen'), chat: $('chat-screen') };
  const loginForm = $('login-form');
  const loginName = $('login-name');
  const loginError = $('login-error');
  const chatList = $('chat-list');
  const emptyList = $('empty-list');
  const newChatSheet = $('new-chat-sheet');
  const newChatName = $('new-chat-name');
  const newChatError = $('new-chat-error');
  const meSheet = $('me-sheet');
  const tripSheet = $('trip-sheet');
  const messageList = $('message-list');
  const composer = $('composer');
  const composerText = $('composer-text');
  const toast = $('toast');

  // ---------- State ----------

  let me = null;              // my username once logged in
  let password = null;        // my password, in memory only (see savePassword)
  const MIN_PASSWORD = 6;     // the server's rule (db/accounts.js)
  // "history" requests waiting for their answer: id -> chat key. (Java: HashMap)
  const historyRequests = new Map();
  let format = 'json';        // current wire format: "json" or "pipe"
  let loginFormat = 'json';   // the format picked on the log in screen
  let transport = 'ws';       // "ws" (WebSocket) or "poll" (long polling, JSON only)
  let loginTransport = 'ws';  // the connection picked on the log in screen
  let connection = 'offline'; // last status from net.js: "connecting", "online", "offline"
  let everOnline = false;     // true after the first successful connect
  let rttMs = null;           // last measured time to the server and back, in ms (see measureServer)
  let openChat = null;        // key of the conversation on screen, or null
  let filter = 'all';         // chat list chips: "all", "people" or "groups"
  let groupPicks = new Set(); // people ticked in "New group" (Java: HashSet<String>)
  let addedPeople = [];       // people typed into "Add by username" (live mode, no presence)
  // create-group requests waiting for the server's answer: id -> { name, members }.
  // The server never sends the "created the group" message back to its creator,
  // so the creator's phone makes the group itself when the ack comes. (Java: HashMap)
  const pendingGroups = new Map();
  let creatingId = null;      // the create-group request the New group sheet is waiting for
  let tipDismissed = false;   // demo mode remembers "Got it" only until a reload
  let toastTimer = null;

  // Phase 3: the real-world states (design/boards/States.dc.html).
  let netInfo = { attempt: 0, retryInMs: 0 }; // from net.js: failed tries in a row, wait before the next
  let retryAt = 0;            // when net.js tries again
  let downSince = 0;          // when the connection dropped (0 while online or before the first connect)
  let seenAt = 0;             // when this phone was last online, from the saved session (after a reload)
  let loginPending = false;   // fresh login: stay on Log in until the server answers the hello
  let listSettled = false;    // the server answered and replayed: an empty list is really empty
  let catchUp = null;         // messages the server replayed after a reconnect (see startCatchUp)
  let switchNote = null;      // "Now using Pipe" waits until the new connection is up
  let phoneOffline = false;   // demo mode: pretend the phone lost its Wi-Fi
  let bannerTimer = null;
  let tickTimer = null;

  // ---------- Small helpers ----------

  function showScreen(name) {
    for (const key of Object.keys(screens)) {
      screens[key].hidden = key !== name;
    }
    // The browser bar takes the hero's blue on Log in (see theme.js).
    document.documentElement.classList.toggle('on-login', name === 'login');
    Theme.updateThemeColor();
  }

  // Hides every part whose feature is off (data-feature="groups" and so on).
  // toggleAttribute, not .hidden: SVG icons have no .hidden property.
  function applyFeatures() {
    for (const element of document.querySelectorAll('[data-feature]')) {
      element.toggleAttribute('hidden', !FEATURES[element.dataset.feature]);
    }
  }

  // Returns an error text, or null if the name is acceptable. The server refuses
  // commas and spaces at either end, so those get their own words.
  function checkName(name) {
    if (name !== '' && name !== name.trim()) {
      return 'No spaces at the start or end of a username.';
    }
    if (name.includes(',')) {
      return 'A username cannot have a comma.';
    }
    if (!NAME_PATTERN.test(name)) {
      return 'Use 1-20 letters, digits, _ - or .';
    }
    if (name.toLowerCase() === 'server') {
      return '"server" is reserved'; // the server signs its own acks with from = "server"
    }
    return null;
  }

  function showError(element, text) {
    element.textContent = text;
    element.hidden = text === null;
  }

  function showToast(text) {
    toast.textContent = text;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, TOAST_MS);
  }

  // Raises one option of a segmented control (.thumb) and lowers the rest (.off).
  // classList, not className, so other classes (.press) stay; the colours fade
  // between the two (see "Segmented controls" in app.css).
  function setThumb(button, on, offClass) {
    button.classList.toggle('thumb', on);
    button.classList.toggle(offClass || 'off', !on);
  }

  // Selects one option of a segmented control (a .track of buttons with
  // data-format): the chosen one becomes the raised .thumb, the others .off.
  function selectFormat(track, value) {
    for (const button of track.querySelectorAll('button[data-format]')) {
      const on = button.dataset.format === value;
      setThumb(button, on);
      button.setAttribute('aria-checked', on ? 'true' : 'false');
    }
  }

  // Shows which connection is picked, and turns Pipe off while long polling
  // is on (the server's long polling speaks JSON only), with the line saying why.
  function selectTransport(prefix, value) {
    for (const button of $(prefix + '-transport').querySelectorAll('button')) {
      const on = button.dataset.transport === value;
      setThumb(button, on);
      button.setAttribute('aria-checked', on ? 'true' : 'false');
    }
    const pipe = $(prefix + '-format').querySelector('[data-format="pipe"]');
    pipe.disabled = value === 'poll';
    $(prefix + '-pipe-note').hidden = value !== 'poll';
  }

  // Same for a two-button track whose buttons use aria-pressed (tabs).
  function selectTab(onButton, offButton) {
    setThumb(onButton, true);
    onButton.setAttribute('aria-pressed', 'true');
    setThumb(offButton, false);
    offButton.setAttribute('aria-pressed', 'false');
  }

  // Gives an avatar element its letter and pastel colour. A group takes the
  // colour of the person who made it (colourKey), so its colour never changes.
  function fillAvatar(element, name, colourKey) {
    element.textContent = Util.initials(name);
    element.style.setProperty('--avatar', Util.avatarColor(colourKey || name));
  }

  // "Team 4 (CSEN503)" -> "Team 4", for "Message Team 4".
  function shortName(name) {
    return name.replace(/\s*\(.*\)\s*$/, '');
  }

  function saveSession() {
    if (DEMO || me === null) return; // logged out: never write the session back
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify({ username: me, format: format, transport: transport, seenAt: seenAt }));
    } catch (err) { /* storage blocked: we just won't auto-login next time */ }
  }

  // The password stays in memory (password) and in sessionStorage, which the
  // browser forgets when the tab closes: a reload logs in again by itself,
  // reopening the app asks for the password. Never in localStorage.
  const PASSWORD_KEY = 'lamma:password';

  function savePassword() {
    try {
      sessionStorage.setItem(PASSWORD_KEY, JSON.stringify({ username: me, password: password }));
    } catch (err) { /* blocked: the next reload asks for the password */ }
  }

  function loadPassword(username) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(PASSWORD_KEY));
      return saved && saved.username === username && typeof saved.password === 'string' ? saved.password : null;
    } catch (err) {
      return null;
    }
  }

  function forgetPassword() {
    password = null;
    try { sessionStorage.removeItem(PASSWORD_KEY); } catch (err) { /* ignore */ }
  }

  function loadSession() {
    try {
      return JSON.parse(localStorage.getItem(SESSION_KEY));
    } catch (err) {
      return null;
    }
  }

  // ---------- Presence (who is online) ----------
  // Live: GET /stats lists every logged-in connection (phones: [{ user, since, ... }]).
  // The app reads it every PRESENCE_MS while the page is visible. A user on two
  // phones counts once, from their earliest login. A phone on long polling stays
  // in the list for up to 30 s after it leaves (the server's offline sweep).
  // Demo: the people in demo.js, online from their "since" time.
  const PRESENCE_MS = 5000;
  let presence = [];          // [{ name, since }] online now, oldest login first, not counting me
  let presenceKey = '';       // the list as a string, to re-draw only when it changes
  let presenceTimer = null;

  // People who were online at the given time, not counting me.
  function onlinePeople(time) {
    if (!FEATURES.presence) return [];
    if (DEMO) return DEMO.people.filter((p) => p.name !== DEMO.me && p.since !== null && p.since <= time);
    return presence.filter((p) => p.name !== me); // me may have logged in since the last read
  }

  function isOnline(name) {
    return onlinePeople(Clock.now()).some((p) => p.name === name);
  }

  // Everyone the app knows on this network (online or not), not counting me.
  // Who "New group" and "On this network" offer: whoever is online (in the order
  // they joined), then the people I already chat with, then anyone added by username.
  function knownPeople() {
    if (FEATURES.presence && DEMO) return DEMO.people.filter((p) => p.name !== DEMO.me);
    const names = onlinePeople(Clock.now()).map((p) => p.name);
    const chats = ChatStore.listConversations().filter((c) => !c.group && c.key !== me).map((c) => c.key);
    for (const name of chats.concat(addedPeople)) {
      if (!names.includes(name)) names.push(name);
    }
    return names.map((name) => ({ name: name }));
  }

  // Turns the server's phone list into presence: one entry per user, leaving me out.
  function readPhones(phones) {
    const firstSeen = new Map(); // name -> earliest login (Java: HashMap<String, Long>)
    for (const phone of Array.isArray(phones) ? phones : []) {
      if (!phone || typeof phone.user !== 'string' || phone.user === me) continue;
      const since = Number(phone.since) || 0;
      if (!firstSeen.has(phone.user) || since < firstSeen.get(phone.user)) firstSeen.set(phone.user, since);
    }
    return Array.from(firstSeen, ([name, since]) => ({ name: name, since: since }))
      .sort((a, b) => a.since - b.since || a.name.localeCompare(b.name));
  }

  // Reads who is online and re-draws what shows it, if anything changed.
  async function readPresence() {
    if (DEMO || !FEATURES.presence || document.visibilityState !== 'visible') return;
    let stats;
    try {
      const response = await fetch('/stats', { cache: 'no-store' });
      if (!response.ok) return;
      stats = await response.json();
    } catch (err) {
      return; // server down: keep the last list; the connection states say the rest
    }
    const next = readPhones(stats.phones);
    const key = next.map((p) => p.name).join(',');
    presence = next;
    if (key === presenceKey) return;
    presenceKey = key;
    renderPresence();
  }

  // Re-draws every place that shows who is online.
  function renderPresence() {
    if (!screens.login.hidden) renderLoginHere();
    if (!screens.list.hidden) renderList();
    if (!screens.chat.hidden && openChat !== null) renderChatHeader(ChatStore.ensureConversation(openChat));
    if (!newChatSheet.hidden && !$('group-pane').hidden) renderPeoplePick();
  }

  function startPresence() {
    if (DEMO || !FEATURES.presence) return;
    clearInterval(presenceTimer);
    readPresence();
    presenceTimer = setInterval(readPresence, PRESENCE_MS);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') readPresence();
  });

  // "Did you mean omar?" for a name nobody has: the closest name this phone
  // knows (online or chatted with), at most 2 letters different.
  function closestName(name) {
    let best = null;
    let bestDistance = 3;
    for (const person of knownPeople()) {
      const distance = editDistance(name.toLowerCase(), person.name.toLowerCase());
      if (person.name !== name && distance < bestDistance) {
        best = person.name;
        bestDistance = distance;
      }
    }
    return best;
  }

  // Levenshtein distance: how many letters to add, remove or change to turn a into b.
  function editDistance(a, b) {
    let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const current = [i];
      for (let j = 1; j <= b.length; j++) {
        current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      previous = current;
    }
    return previous[b.length];
  }

  // ---------- Theme switch ----------

  // Shows the moon in light theme and the sun in dark theme, on every switch.
  function renderThemeButtons() {
    const dark = Theme.get() === 'dark';
    const label = dark ? 'Switch to light theme' : 'Switch to dark theme';
    for (const button of document.querySelectorAll('.theme-switch')) {
      button.setAttribute('aria-label', label);
      button.title = label;
      // SVG elements have no .hidden property, so set the attribute itself.
      button.querySelector('.icon-moon').toggleAttribute('hidden', dark);
      button.querySelector('.icon-sun').toggleAttribute('hidden', !dark);
    }
  }

  for (const button of document.querySelectorAll('.theme-switch')) {
    button.addEventListener('click', () => {
      Theme.toggle();
      renderThemeButtons();
    });
  }

  // ---------- Log in ----------

  $('login-host').textContent = DEMO ? DEMO.host : location.host;

  for (const button of $('login-format').querySelectorAll('button')) {
    button.addEventListener('click', () => {
      loginFormat = button.dataset.format;
      selectFormat($('login-format'), loginFormat);
    });
  }

  for (const button of $('login-transport').querySelectorAll('button')) {
    button.addEventListener('click', () => {
      loginTransport = button.dataset.transport;
      if (loginTransport === 'poll') {
        loginFormat = 'json';
        selectFormat($('login-format'), loginFormat);
      }
      selectTransport('login', loginTransport);
    });
  }

  // Log in / Create account tabs. Create account sends "register" first, then logs in.
  let creating = false;
  function submitWord() {
    return creating ? 'Join the lamma' : 'Log in';
  }
  function clearLoginErrors() {
    showError(loginError, null);
    showError($('name-error'), null);
    showError($('password-error'), null);
    loginName.classList.remove('invalid');
    $('login-password').classList.remove('invalid');
    $('name-suggest').hidden = true;
  }
  $('tab-login').addEventListener('click', () => {
    selectTab($('tab-login'), $('tab-create'));
    creating = false;
    $('login-password').autocomplete = 'current-password';
    $('login-submit').textContent = submitWord();
    clearLoginErrors();
  });
  $('tab-create').addEventListener('click', () => {
    selectTab($('tab-create'), $('tab-login'));
    creating = true;
    $('login-password').autocomplete = 'new-password';
    $('login-submit').textContent = submitWord();
    clearLoginErrors();
  });

  // "3 people are here": who was online when this phone opened the log in screen.
  function renderLoginHere() {
    const card = $('login-here');
    const people = onlinePeople(DEMO ? DEMO.loginAt : Clock.now());
    card.hidden = people.length === 0;
    if (card.hidden) return;
    const avatars = $('login-here-avatars');
    avatars.replaceChildren();
    for (const person of people) {
      const avatar = make('span', 'avatar sm');
      fillAvatar(avatar, person.name);
      avatars.append(avatar);
    }
    const names = people.map((p) => p.name);
    $('login-here-count').textContent = names.length === 1 ? '1 person is here' : names.length + ' people are here';
    $('login-here-names').textContent = Util.listNames(names) + (names.length === 1 ? ' is online now' : ' are online now');
  }

  // Checks the name and password here first, with the server's own rules,
  // so the common mistakes never need a round trip.
  loginForm.addEventListener('submit', (event) => {
    event.preventDefault(); // stop the browser from reloading the page
    if (DEMO) return;
    clearLoginErrors();
    const name = loginName.value; // not trimmed: the server refuses spaces at the ends
    const secret = $('login-password').value;
    const nameProblem = checkName(name);
    let passwordProblem = null;
    if (secret === '') passwordProblem = 'Type your password.';
    else if (creating && secret.length < MIN_PASSWORD) passwordProblem = 'Use at least ' + MIN_PASSWORD + ' characters.';
    if (nameProblem !== null) {
      loginName.classList.add('invalid');
      showError($('name-error'), nameProblem);
    }
    if (passwordProblem !== null) {
      $('login-password').classList.add('invalid');
      showError($('password-error'), passwordProblem);
    }
    if (nameProblem === null && passwordProblem === null) {
      startSession(name, loginFormat, true, { password: secret, register: creating, transport: loginTransport });
    }
  });

  // Log in waits for the server's answer. "Connecting…" on the button meanwhile.
  function setLoginBusy(busy) {
    const button = $('login-submit');
    button.disabled = busy;
    button.textContent = busy ? 'Connecting…' : submitWord();
  }

  // The server said no to register or hello. Back to Log in (also from inside
  // the app, e.g. after a reload with a password changed elsewhere), with the
  // reason next to the field it is about. net.js has stopped reconnecting.
  function handleAuthError(error) {
    const name = me;
    const text = error.text || '';
    loginPending = false;
    forgetPassword();
    me = null;
    loginName.value = name;
    $('login-password').value = '';
    setLoginBusy(false);
    showUnreachable(false);
    if (screens.login.hidden) {
      closeSheets();
      history.replaceState(null, '', location.pathname);
      showLogin();
    }
    clearLoginErrors();
    if (text === 'username already taken') {
      loginName.classList.add('invalid');
      showError($('name-error'), '"' + name + '" is already taken.'); // the board's words
    } else if (/^password must be at least (\d+) characters$/.test(text)) {
      $('login-password').classList.add('invalid');
      showError($('password-error'), 'Use at least ' + /\d+/.exec(text)[0] + ' characters.');
    } else if (text === 'invalid username or password') {
      $('login-password').classList.add('invalid');
      showError(loginError, 'Wrong username or password.');
    } else if (/^A username may not contain commas/.test(text)) {
      loginName.classList.add('invalid');
      showError($('name-error'), 'No commas, and no spaces at the start or end.');
    } else if (text === 'username and password are required') {
      showError(loginError, 'Type a username and a password.');
    } else {
      showError(loginError, reasonInWords(text));
    }
    if ($('password-error').hidden && $('name-error').hidden) $('login-password').focus();
  }

  // "Can't reach 192.168.1.8:3000": the first connect failed. net.js keeps
  // trying on its own; Try again starts the next try now.
  function showUnreachable(show) {
    $('unreachable-title').textContent = 'Can\'t reach ' + (DEMO ? DEMO.host : location.host);
    $('login-unreachable').hidden = !show;
  }

  $('unreachable-retry').addEventListener('click', () => {
    if (DEMO) return;
    showUnreachable(false);
    setLoginBusy(true);
    reconnectNow();
  });

  function reconnectNow() {
    Net.reconnect();
  }

  function showLogin() {
    selectFormat($('login-format'), loginFormat);
    selectTransport('login', loginTransport);
    renderLoginHere();
    showScreen('login');
  }

  // ---------- Session ----------

  // fresh = true: typed on the Log in screen, so wait there for the server.
  // Otherwise (a saved session after a reload) go straight to the chats, which
  // work offline; the connection states show what the network is doing.
  // auth: { password, register }. register = true creates the account first.
  function startSession(username, chosenFormat, fresh, auth) {
    me = username;
    password = auth ? auth.password : null;
    transport = auth && auth.transport === 'poll' ? 'poll' : 'ws';
    format = chosenFormat === 'pipe' && transport === 'ws' ? 'pipe' : 'json';
    $('me-name').textContent = me;
    selectFormat($('me-format'), format);
    selectTransport('me', transport);

    if (DEMO) {
      ChatStore.loadMemory(DEMO.conversations);
      connection = 'online';
      everOnline = true;
      listSettled = true;
      rttMs = DEMO.rttMs;
      showList();
      return;
    }

    ChatStore.load(me);
    Net.onStatus(handleNetStatus);
    Net.onMessage(handleNetMessage);
    if (fresh) {
      loginPending = true;
      seenAt = 0;
      setLoginBusy(true);
      showUnreachable(false);
    }
    // net.js sends "hello" with the password (after "register" for a new account);
    // the server then replays anything I missed.
    Net.connect(me, format, password, { register: !!(auth && auth.register), transport: transport });
    if (!fresh) enterApp();
  }

  // Shows the chats after logging in (or right away after a reload).
  function enterApp() {
    saveSession();
    // If the page was reloaded while a chat was open, reopen it, with the chat
    // list as the history entry underneath so Back still lands on the list.
    const state = history.state;
    if (state && state.chat) {
      history.replaceState(null, '', location.pathname + location.search);
      showList();
      openConversation(state.chat, true);
    } else {
      showList();
    }
  }

  // net.js has no "disconnect", so logging out forgets the session and reloads
  // the page. The saved chats stay on the phone for the next login.
  $('logout-button').addEventListener('click', () => {
    if (DEMO) {
      location.href = location.pathname + '?demo=1';
      return;
    }
    me = null; // nothing may save the session again while the page unloads
    forgetPassword();
    try { localStorage.removeItem(SESSION_KEY); } catch (err) { /* ignore */ }
    history.replaceState(null, '', location.pathname);
    location.reload();
  });

  // ---------- Connection status pill ----------

  function renderStatus() {
    const pill = $('status-pill');
    const online = connection === 'online';
    const view = connectionView();
    let word;
    let detail = '';
    if (online) {
      word = 'Online';
      detail = (rttMs !== null ? rttMs + ' ms to the server, ' : '') + 'sending ' + FORMAT_NAMES[format]
        + (transport === 'poll' ? ' by long polling' : '');
    } else if (view !== null && view.kind === 'offline') {
      word = 'You\'re offline.';
    } else if (view !== null) {
      word = 'Reconnecting…';
      detail = retryLine();
    } else {
      word = everOnline ? 'Reconnecting…' : 'Connecting…';
    }
    pill.classList.toggle('idle', !online);
    $('status-word').textContent = word;
    $('status-detail').textContent = detail;
    $('status-detail').hidden = detail === '';
  }

  // net.js reports "connecting", "online" or "offline", with
  // info = { attempt, retryInMs }: failed tries in a row, and the wait before the next.
  function handleNetStatus(status, info) {
    netInfo = info || { attempt: 0, retryInMs: 0 };
    const now = Date.now();
    if (status === 'online') {
      everOnline = true;
    } else if (connection === 'online') {
      downSince = now;           // the connection just dropped
      seenAt = now;
      saveSession();
    }
    if (status === 'offline') {
      retryAt = now + netInfo.retryInMs;
      listSettled = true;        // no server: show "No chats yet" rather than placeholders forever
      if (loginPending) {
        setLoginBusy(false);
        showUnreachable(true);
      }
    }
    connection = status;
    if (status === 'online' && switchNote !== null) {
      showFormatBanner(switchNote); // net.js resends the waiting messages right after "online"
      switchNote = null;
    }
    renderConnection();
  }

  // ---------- Time to the server ----------
  // "38 ms to the server": how long a small GET /stats takes there and back.
  // Measured after every login, then every 30 s while online. Never from the
  // hello: its answer waits for the server to check the password (seconds).
  // A message's own ack (handleAck) also updates it.
  const MEASURE_EVERY_MS = 30000;

  async function measureServer() {
    if (DEMO || me === null) return;
    const started = performance.now();
    try {
      const response = await fetch('/stats', { cache: 'no-store' });
      await response.json();
      if (!response.ok) return;
      rttMs = Math.round(performance.now() - started);
      if (!screens.list.hidden) renderStatus();
    } catch (err) { /* no answer: keep the last measurement */ }
  }

  setInterval(() => {
    if (connection === 'online' && document.visibilityState === 'visible') measureServer();
  }, MEASURE_EVERY_MS);

  // ---------- Offline, Reconnecting, Caught up ----------

  // What the connection looks like to the user, or null when there is nothing to say:
  //   { kind: 'offline' }       the phone itself has no network
  //   { kind: 'reconnecting' }  the phone has network, the server does not answer
  // A drop shorter than SHORT_DROP_MS shows nothing: net.js is already back.
  function connectionView() {
    if (connection === 'online' || loginPending || me === null) return null;
    if (phoneOffline || !navigator.onLine) return { kind: 'offline' };
    const down = Clock.now() - downSince;
    if (netInfo.attempt === 0 && downSince !== 0 && down < SHORT_DROP_MS) return null;
    if (netInfo.attempt === 0 && downSince === 0) return null; // first connect after a reload, still trying
    return { kind: 'reconnecting' };
  }

  // "Try 3 failed. Next try in 4 s." (counts down every second)
  function retryLine() {
    const lead = netInfo.attempt > 0 ? 'Try ' + netInfo.attempt + ' failed.' : 'Connection lost.';
    if (connection === 'connecting') return lead + ' Trying again now.';
    const seconds = Math.max(1, Math.ceil((retryAt - Clock.now()) / 1000));
    return lead + ' Next try in ' + seconds + ' s.';
  }

  // Re-draws whatever shows the connection: the pill on Chats, the banner in a chat.
  // While the connection is down, a timer keeps the countdown going.
  function renderConnection() {
    if (!screens.list.hidden) renderStatus();
    if (!screens.chat.hidden) renderConnBanner();
    const down = connection !== 'online' && !DEMO;
    if (down && tickTimer === null) {
      tickTimer = setInterval(renderConnection, 1000);
    } else if (!down && tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  }

  window.addEventListener('online', renderConnection);
  window.addEventListener('offline', renderConnection);

  // Messages of the open chat still waiting on the phone (◷).
  function waitingIn(key) {
    return ChatStore.ensureConversation(key).messages.filter((m) => m.mine && m.status === 'sending').length;
  }

  function plural(count, one, many) {
    return count + ' ' + (count === 1 ? one : many);
  }

  // The banner under the chat header. Built again only when its kind changes,
  // so the Try now button keeps focus while the countdown text updates.
  function renderConnBanner() {
    const box = $('conn-banner');
    const view = connectionView();
    let kind = view !== null ? view.kind : null;
    if (kind === null && caughtUpCount(openChat) > 0) kind = 'caught-up';

    if (kind === null) {
      box.hidden = true;
      box.dataset.kind = '';
      return;
    }
    if (box.dataset.kind !== kind) {
      box.dataset.kind = kind;
      box.className = 'state-banner ' + kind;
      box.replaceChildren();
      if (kind === 'offline') {
        box.innerHTML = ICONS.wifiOff; // a fixed drawing, never user text
        const text = make('div', 'offline-text');
        box.append(text);
      } else if (kind === 'reconnecting') {
        const head = make('div', 'retry-head');
        head.innerHTML = ICONS.retry;
        head.append(make('strong', null, 'Reconnecting…'));
        const bar = make('div', 'retry-bar');
        bar.append(make('span'));
        const tryNow = make('button', 'press btn-small btn-plain', 'Try now');
        tryNow.type = 'button';
        tryNow.addEventListener('click', () => { if (!DEMO) reconnectNow(); });
        const line = make('div', 'retry-line');
        line.setAttribute('aria-live', 'off'); // the countdown is not read out every second
        box.append(head, line, bar, tryNow);
      } else {
        box.append(make('div', 'caught-up-text'));
        markCaughtUpShown(openChat);
      }
    }
    if (kind === 'offline') {
      const waiting = waitingIn(openChat);
      const text = box.querySelector('.offline-text');
      text.replaceChildren(make('strong', null, 'You\'re offline.'), ' ' + (waiting > 0
        ? plural(waiting, 'message', 'messages') + ' will send when you\'re back.'
        : 'Messages will send when you\'re back.'));
    } else if (kind === 'reconnecting') {
      box.querySelector('.retry-line').textContent = retryLine();
      const wait = Math.min(netInfo.retryInMs, MAX_RETRY_MS);
      box.querySelector('.retry-bar > span').style.width = Math.round(wait / MAX_RETRY_MS * 100) + '%';
    } else {
      box.querySelector('.caught-up-text').textContent = 'Back online. '
        + plural(caughtUpCount(openChat), 'message', 'messages') + ' arrived while you were away.';
    }
    box.hidden = false;
  }

  // ---- Caught up: what the server replayed after a reconnect ----
  // The server answers the hello and then sends everything that waited for us,
  // with no "done" marker, so anything new within REPLAY_WINDOW_MS counts.
  function startCatchUp(since) {
    catchUp = { since: since, at: Date.now(), until: Date.now() + REPLAY_WINDOW_MS, counts: {}, first: {}, shown: {} };
    setTimeout(endCatchUp, REPLAY_WINDOW_MS);
  }

  function endCatchUp() {
    listSettled = true;
    if (catchUp === null) return;
    catchUp.until = 0;
    // Nothing arrived, or a fresh login (no "since"): nothing to say.
    if (Object.keys(catchUp.counts).length === 0 || catchUp.since === 0) catchUp = null;
    if (!screens.chat.hidden && openChat !== null) {
      renderMessages(true);
      renderConnBanner();
    }
    if (!screens.list.hidden) renderList();
  }

  function inReplay() {
    return catchUp !== null && catchUp.until !== 0 && Date.now() < catchUp.until;
  }

  // How many messages arrived in this chat while away, while the banner may still show.
  function caughtUpCount(key) {
    if (catchUp === null || inReplay() || key === null || !catchUp.counts[key]) return 0;
    const shown = catchUp.shown[key];
    if (shown !== undefined && Date.now() - shown > CAUGHT_UP_MS) return 0;
    return catchUp.counts[key];
  }

  function markCaughtUpShown(key) {
    if (catchUp === null || catchUp.shown[key] !== undefined) return;
    catchUp.shown[key] = Date.now();
    setTimeout(() => { if (openChat === key) renderConnBanner(); }, CAUGHT_UP_MS + 50);
  }

  // The phone saves when it was last online, so a reload can still say "New since".
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && me !== null && !DEMO && connection === 'online') {
      seenAt = Date.now();
      saveSession();
    }
  });

  // ---------- Chats screen ----------

  function greeting() {
    const hour = new Date(Clock.now()).getHours();
    const part = hour >= 5 && hour < 12 ? 'Good morning' : hour >= 12 && hour < 17 ? 'Good afternoon' : 'Good evening';
    // A no-break space inside "Good afternoon": a long name then moves to the
    // second line on its own, instead of splitting the greeting.
    return part.replace(' ', '\u00A0') + ', ' + me.charAt(0).toUpperCase() + me.slice(1);
  }

  function showList() {
    if (catchUp !== null && openChat !== null && catchUp.shown[openChat] !== undefined) {
      delete catchUp.first[openChat]; // "New since" was seen: not shown again
      delete catchUp.counts[openChat];
    }
    openChat = null;
    closeSheets();
    showScreen('list');
    renderList();
  }

  // Does this conversation pass the chips and the search box?
  function matches(conversation, query) {
    if (conversation.group && !FEATURES.groups) return false;
    if (filter === 'people' && conversation.group) return false;
    if (filter === 'groups' && !conversation.group) return false;
    if (query === '') return true;
    if (ChatStore.titleOf(conversation.key).toLowerCase().includes(query)) return true;
    return conversation.messages.some((m) => m.text.toLowerCase().includes(query));
  }

  function renderList() {
    $('greeting').textContent = greeting();
    renderStatus();
    renderOnlineRow();

    const query = $('search').value.trim().toLowerCase();
    const all = ChatStore.listConversations();
    chatList.replaceChildren(); // remove the old rows
    let totalUnread = 0;
    for (const conversation of all) {
      totalUnread += conversation.unread;
      if (matches(conversation, query)) {
        chatList.append(makeRow(conversation));
      }
    }
    // Loading: placeholders until the server has answered and replayed;
    // after that an empty list says "No chats yet".
    const loading = all.length === 0 && !listSettled;
    $('loading-list').hidden = !loading;
    emptyList.hidden = all.length !== 0 || loading;
    if (!emptyList.hidden) renderEmpty();
    document.title = (totalUnread > 0 ? '(' + totalUnread + ') ' : '') + 'lamma';
  }

  // ✓ and ✓✓ are drawn as SVG, so they look the same on every phone (as text
  // they fall back to different fonts). The drawings are fixed strings, never
  // user text. ◷ (sending) stays a text glyph.
  const TICK_SVG = {
    sent: '<svg class="tick-svg single" viewBox="0 0 7.6 6" aria-hidden="true"><path d="M1 3.2l1.8 1.8 3.8-4"/></svg>',
    delivered: '<svg class="tick-svg double" viewBox="0 0 14.6 6" aria-hidden="true"><path d="M1 3.2l1.8 1.8 3.8-4M8 3.2l1.8 1.8 3.8-4"/></svg>',
  };
  // Fixed drawings from design/boards/States.dc.html (never user text).
  const ICONS = {
    wifiOff: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M2 9a15 15 0 0 1 20 0M5.5 12.5a10 10 0 0 1 13 0M9 16a5 5 0 0 1 6 0M3 3l18 18"></path></svg>',
    retry: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-3-6.2M20 4v4h-4"></path></svg>',
    pipe: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M6 4v16M12 4v16M18 4v16"></path></svg>',
    json: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4c-2 0-3 1-3 3v2c0 1.5-1 3-2.5 3C5 12 6 13.5 6 15v2c0 2 1 3 3 3M15 4c2 0 3 1 3 3v2c0 1.5 1 3 2.5 3-1.5 0-2.5 1.5-2.5 3v2c0 2-1 3-3 3"></path></svg>',
  };

  const TICK_LABELS = {
    sending: 'Sending',
    sent: 'Stored on the server',
    delivered: 'Delivered',
    failed: 'Not sent',
  };

  function makeTick(status) {
    const tick = make('span', 'tick ' + status);
    if (TICK_SVG[status]) {
      tick.innerHTML = TICK_SVG[status];
    } else {
      tick.textContent = status === 'sending' ? '◷' : '!';
    }
    tick.setAttribute('role', 'img');
    tick.setAttribute('aria-label', TICK_LABELS[status]);
    return tick;
  }

  // One row of the Recent list: avatar, name, last message, time, unread count.
  function makeRow(conversation) {
    const row = make('button', 'list-row press');
    row.type = 'button';

    const avatar = make('span', conversation.group ? 'avatar group' : 'avatar');
    fillAvatar(avatar, ChatStore.titleOf(conversation.key), conversation.createdBy);
    if (FEATURES.presence && !conversation.group && !isOnline(conversation.key)) {
      avatar.classList.add('away');
    }
    row.append(avatar);

    const main = make('span', 'list-row-main');
    main.append(make('span', 'list-row-name', ChatStore.titleOf(conversation.key)));
    const last = conversation.messages[conversation.messages.length - 1];
    const preview = make('span', 'list-row-preview');
    if (last === undefined) {
      preview.append(make('span', 'preview-text', 'No messages yet'));
    } else {
      // A chat with one person: my last message shows its ticks, or "Not sent".
      // A group: every message starts with who wrote it, "You:" for mine.
      let text = last.text.replace(/`/g, ''); // code marks only matter inside the chat
      if (last.system) {
        text = groupNote(conversation); // "ali created the group and added you, ..."
      } else if (conversation.group) {
        text = (last.mine ? 'You' : last.from) + ': ' + text;
      } else if (last.mine && last.status === 'failed') {
        preview.append(make('span', 'preview-failed', 'Not sent'));
      } else if (last.mine) {
        preview.append(makeTick(last.status));
        text = ' ' + text;
      }
      const textSpan = make('span', 'preview-text', text);
      textSpan.dir = 'auto';
      preview.append(textSpan);
    }
    main.append(preview);
    row.append(main);

    const side = make('span', 'list-row-side');
    const timeText = last ? Util.time(last.timestamp) : '';
    side.append(make('span', 'list-row-time' + (conversation.unread > 0 ? ' unread' : ''), timeText));
    if (conversation.unread > 0) {
      const badge = make('span', 'badge', String(conversation.unread));
      badge.setAttribute('aria-label', conversation.unread + ' unread');
      side.append(badge);
    }
    row.append(side);

    row.addEventListener('click', () => openConversation(conversation.key, true));
    return row;
  }

  // "No chats yet": points at who is here (with presence), otherwise at New chat.
  function renderEmpty() {
    const here = onlinePeople(Clock.now());
    const action = $('empty-action');
    if (FEATURES.presence && here.length > 0) {
      $('empty-here').textContent = (here.length === 1 ? '1 person is' : here.length + ' people are') + ' on this network right now.';
      action.textContent = 'Say hi to ' + here[0].name;
      action.dataset.person = here[0].name;
    } else {
      $('empty-here').textContent = '';
      action.textContent = 'New chat';
      action.dataset.person = '';
    }
    $('empty-here').hidden = $('empty-here').textContent === '';
  }

  $('empty-action').addEventListener('click', (event) => {
    const person = event.currentTarget.dataset.person;
    if (person) openConversation(person, true);
    else openNewChat('person');
  });

  // "On this network": everyone known, online first in the order they joined.
  function renderOnlineRow() {
    if (!FEATURES.presence) return;
    const row = $('online-row');
    row.replaceChildren();
    const online = onlinePeople(Clock.now());
    const people = knownPeople();
    // Nobody to show yet (a new account, nobody else on the Wi-Fi): hide the
    // whole section instead of a heading over an empty row.
    $('online-section').hidden = people.length === 0;
    $('online-count').textContent = online.length + ' online';
    for (const person of people) {
      const here = online.some((p) => p.name === person.name);
      const button = make('button', here ? 'person press' : 'person press away');
      button.type = 'button';
      const avatar = make('span', here ? 'avatar lg' : 'avatar lg away');
      fillAvatar(avatar, person.name);
      if (here) avatar.append(make('span', 'presence'));
      button.append(avatar, make('span', null, person.name));
      button.addEventListener('click', () => openConversation(person.name, true));
      row.append(button);
    }
  }

  for (const chip of document.querySelectorAll('.chip')) {
    chip.addEventListener('click', () => {
      filter = chip.dataset.filter;
      for (const other of document.querySelectorAll('.chip')) {
        const on = other === chip;
        setThumb(other, on, 'chip-off');
        other.setAttribute('aria-selected', on ? 'true' : 'false');
      }
      renderList();
    });
  }

  $('search').addEventListener('input', renderList);

  // ---------- Tab bar ----------

  // Chats is the screen already open: tapping it goes back to the top of the list.
  $('tab-chats').addEventListener('click', () => {
    document.querySelector('#list-screen .list-scroll').scrollTop = 0;
  });
  $('tab-people').addEventListener('click', (event) => {
    event.preventDefault();
    openNewChat('person');
  });
  $('tab-me').addEventListener('click', (event) => {
    event.preventDefault();
    meSheet.hidden = false;
    hideMessageBanner();
    sheetOpened(meSheet);
  });

  // ---------- Sheets ----------

  function closeSheets() {
    newChatSheet.hidden = true;
    meSheet.hidden = true;
    closeTrip();
  }

  // Anything marked data-close (the close button, the dimmed area) closes its sheet.
  for (const element of document.querySelectorAll('[data-close]')) {
    element.addEventListener('click', () => {
      if (element.closest('#trip-sheet')) closeTrip();
      else element.closest('.scrim').hidden = true;
    });
  }

  // ---------- Keyboard and screen readers in sheets ----------
  // A sheet is a modal dialog: focus moves into it when it opens, Tab stays
  // inside it, and when it closes focus goes back to what opened it.
  let focusBeforeSheet = null;

  function sheetOpened(scrim, target) {
    focusBeforeSheet = document.activeElement;
    const first = target || scrim.querySelector('.btn-close');
    // Opened by a tap: focus moves (screen readers follow it) without the
    // keyboard ring. Opened from the keyboard, the ring shows as usual.
    const byKeyboard = focusBeforeSheet !== null && focusBeforeSheet.matches(':focus-visible');
    if (first) first.focus({ focusVisible: byKeyboard });
  }

  // Called by a MutationObserver whenever a sheet is hidden again.
  // A message bubble is drawn again when the trip sheet closes, so it is found
  // again by its message id.
  function sheetClosed() {
    if (sheetOpen()) return;
    let target = focusBeforeSheet;
    if (target && !document.contains(target) && target.closest('[data-id]')) {
      const id = target.closest('[data-id]').dataset.id;
      target = messageList.querySelector('[data-id="' + CSS.escape(id) + '"] .bubble');
    }
    if (target && document.contains(target) && !target.closest('[hidden]')) {
      target.focus();
    }
    focusBeforeSheet = null;
  }
  const sheetWatcher = new MutationObserver(() => {
    if (!sheetOpen()) sheetClosed();
  });
  for (const scrim of [newChatSheet, meSheet, tripSheet]) {
    sheetWatcher.observe(scrim, { attributes: true, attributeFilter: ['hidden'] });
  }

  // The controls Tab can reach inside an element, in order.
  function focusables(root) {
    return [...root.querySelectorAll('button, a[href], input, textarea, select')]
      .filter((el) => !el.disabled && !el.closest('[hidden]') && el.getClientRects().length > 0);
  }

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Tab' && sheetOpen()) {
      const open = [newChatSheet, meSheet, tripSheet].find((scrim) => !scrim.hidden);
      const list = focusables(open.querySelector('.sheet'));
      if (list.length === 0) return;
      const first = list[0];
      const last = list[list.length - 1];
      if (!open.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
      return;
    }
    if (event.key === 'Escape') closeSheets();
  });

  // ---------- New chat sheet ----------

  $('new-chat-button').addEventListener('click', () => openNewChat('person'));

  function openNewChat(mode) {
    newChatName.value = '';
    $('group-name').value = '';
    $('add-person-name').value = '';
    groupPicks = new Set();
    addedPeople = [];
    creatingId = null; // a request still in flight is handled by handleAck, but no longer opens the chat
    showError(newChatError, null);
    showError($('group-error'), null);
    showError($('add-person-error'), null);
    setSheetMode(mode);
    newChatSheet.hidden = false;
    hideMessageBanner();
    sheetOpened(newChatSheet, mode === 'person' ? newChatName : null); // New group: no keyboard over the people list
  }

  function setSheetMode(mode) {
    const person = mode === 'person';
    if (person) selectTab($('mode-person'), $('mode-group'));
    else selectTab($('mode-group'), $('mode-person'));
    $('person-pane').hidden = !person;
    $('group-pane').hidden = person;
    // "New group" fills the screen as in the design; one name field needs only a short sheet.
    $('new-chat-form').classList.toggle('tall', !person);
    newChatSheet.querySelector('.sheet-gap').classList.toggle('fixed', !person);
    if (!person) renderPeoplePick();
  }

  $('mode-person').addEventListener('click', () => setSheetMode('person'));
  $('mode-group').addEventListener('click', () => setSheetMode('group'));

  // "Message someone": open (or start) a chat with that username.
  $('new-chat-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if ($('person-pane').hidden) return;
    const name = newChatName.value.trim();
    let problem = checkName(name);
    if (problem === null && name === me) {
      problem = 'That is you';
    }
    showError(newChatError, problem);
    if (problem === null) {
      ChatStore.ensureConversation(name);
      openConversation(name, true);
    }
  });

  // "New group": one checkbox row per person on the network.
  function renderPeoplePick() {
    const list = $('people-pick');
    list.replaceChildren();
    const online = onlinePeople(Clock.now());
    for (const person of knownPeople()) {
      const here = online.some((p) => p.name === person.name);
      const picked = groupPicks.has(person.name);
      const row = make('button', 'pick-row press');
      row.type = 'button';
      row.setAttribute('role', 'checkbox');
      row.setAttribute('aria-checked', picked ? 'true' : 'false');

      const avatar = make('span', here || !FEATURES.presence ? 'avatar pick' : 'avatar pick away');
      fillAvatar(avatar, person.name);
      const main = make('span', 'pick-main');
      main.append(make('span', 'pick-name', person.name));
      if (FEATURES.presence) { // without presence, the app cannot say who is online
        main.append(make('span', here ? 'pick-status' : 'pick-status away',
          here ? 'Online now' : (person.offlineNote || 'Offline')));
      }
      const check = make('span', 'check');
      check.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5 9-10"></path></svg>';
      row.append(avatar, main, check);

      row.addEventListener('click', () => {
        if (groupPicks.has(person.name)) groupPicks.delete(person.name);
        else groupPicks.add(person.name);
        renderPeoplePick();
      });
      list.append(row);
    }
    // The group size counts you as well.
    const count = groupPicks.size;
    $('picked-count').textContent = String(count);
    // Live, people who are offline can still be added by username; the demo
    // shows the board, where everyone on the network is in the list.
    $('add-person').hidden = FEATURES.presence && !!DEMO;
    const button = $('create-group');
    if (creatingId !== null) {
      button.textContent = 'Creating group';
      button.disabled = true;
      return;
    }
    button.textContent = count === 0 ? 'Pick at least one person' : 'Create group of ' + (count + 1);
    button.disabled = count === 0;
  }

  // "Add by username": checks the name like the login does, then ticks it.
  function addPerson() {
    const name = $('add-person-name').value.trim();
    let problem = checkName(name);
    if (problem === null && name === me) problem = 'That is you';
    showError($('add-person-error'), problem);
    if (problem !== null) return;
    if (!addedPeople.includes(name)) addedPeople.push(name);
    groupPicks.add(name);
    $('add-person-name').value = '';
    renderPeoplePick();
  }
  $('add-person-button').addEventListener('click', addPerson);
  $('add-person-name').addEventListener('input', () => showError($('add-person-error'), null));
  $('add-person-name').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault(); // Enter adds the name instead of sending the form
      addPerson();
    }
  });

  // Demo mode makes the group in memory. Live, the server makes it: the request
  // waits in net.js's outbox like a message, and the group opens when the server
  // acks (handleAck) or the sheet shows why it refused (handleError).
  $('create-group').addEventListener('click', () => {
    const name = $('group-name').value.trim() || 'New group';
    const members = [me].concat(Array.from(groupPicks));
    showError($('group-error'), null);
    if (DEMO) {
      openNewGroup(name, me, members, Clock.now(), 'amr-demo-group-' + Clock.now());
      return;
    }
    creatingId = Net.createGroup(name, Array.from(groupPicks));
    pendingGroups.set(creatingId, { name: name, members: members, at: Date.now() });
    renderPeoplePick();
  });

  // Stores a group this phone created (with its "created the group" note) and
  // opens it, if the New group sheet is still waiting for it.
  function openNewGroup(name, creator, members, timestamp, id) {
    const key = ChatStore.groupKey(name);
    ChatStore.setGroupInfo(key, creator, members);
    ChatStore.addIncoming({
      id: id, from: creator, group: name, timestamp: timestamp,
      text: creator + ' created the group with ' + members.join(', '),
    }, true, { system: true });
    openConversation(key, true);
  }

  // ---------- Me sheet ----------

  // Switching format closes the socket and reconnects with ?format=<new>.
  // Messages still waiting for an ack are resent in the new format.
  for (const button of $('me-format').querySelectorAll('button')) {
    button.addEventListener('click', () => {
      if (button.dataset.format === format) return;
      format = button.dataset.format;
      selectFormat($('me-format'), format);
      saveSession();
      // "Now using Pipe. 1 waiting message was resent in Pipe." shows once the
      // new connection is up, because that is when net.js resends them.
      const note = { format: format, waiting: waitingEverywhere() };
      if (DEMO) {
        showFormatBanner(note);
      } else {
        switchNote = note;
        Net.setProtocol(format);
      }
      renderStatus();
    });
  }

  // Switching the connection logs in again over the other transport; waiting
  // messages are resent over it. Long polling sends JSON, so Pipe goes off.
  for (const button of $('me-transport').querySelectorAll('button')) {
    button.addEventListener('click', () => {
      if (button.dataset.transport === transport) return;
      transport = button.dataset.transport;
      if (transport === 'poll' && format === 'pipe') {
        format = 'json';
        selectFormat($('me-format'), format);
      }
      selectTransport('me', transport);
      saveSession();
      if (!DEMO) Net.setTransport(transport);
      renderStatus();
    });
  }

  function sheetOpen() {
    return !newChatSheet.hidden || !meSheet.hidden || !tripSheet.hidden;
  }

  function waitingEverywhere() {
    let count = 0;
    for (const conversation of ChatStore.listConversations()) {
      count += conversation.messages.filter((m) => m.mine && m.status === 'sending').length;
    }
    return count;
  }

  // ---------- Glass banner at the top ----------

  function showTopBanner(body) {
    const banner = $('top-banner');
    banner.replaceChildren(body);
    banner.hidden = false;
    clearTimeout(bannerTimer);
    if (!DEMO) bannerTimer = setTimeout(() => { banner.hidden = true; }, BANNER_MS);
  }

  // "Now using Pipe. 1 waiting message was resent in Pipe. Your chats didn't change."
  function showFormatBanner(note) {
    const name = FORMAT_NAMES[note.format];
    const body = make('div', 'banner-body format');
    const tile = make('span', 'format-tile ' + note.format);
    tile.setAttribute('aria-hidden', 'true');
    tile.innerHTML = ICONS[note.format];
    const text = make('div', 'banner-text');
    text.append(make('strong', null, 'Now using ' + name + '.'), ' ');
    if (note.waiting > 0) {
      text.append(plural(note.waiting, 'waiting message was', 'waiting messages were') + ' resent in ' + name + '. ');
    }
    text.append("Your chats didn't change.");
    body.append(tile, text);
    showTopBanner(body);
  }

  // A sheet opening clears a message banner (a sheet is modal). "Now using
  // Pipe" stays: it answers the switch made in the Me sheet.
  function hideMessageBanner() {
    const banner = $('top-banner');
    if (banner.querySelector('button.banner-body') !== null) banner.hidden = true;
  }

  // A message in a chat that is not on screen: tap the banner to open that chat.
  // A group message says who wrote it: "yassin: pull before 10".
  function showMessageBanner(key, message, previewText) {
    const body = make('button', 'banner-body press');
    body.type = 'button';
    const avatar = make('span', 'avatar pick');
    const title = ChatStore.titleOf(key);
    fillAvatar(avatar, title);
    let preview = previewText || message.text.replace(/`/g, '');
    if (!previewText && ChatStore.isGroupKey(key)) preview = message.from + ': ' + preview;
    const text = make('span', 'banner-text');
    text.append(make('strong', null, title), make('br'), make('span', 'preview', preview));
    body.append(avatar, text, make('span', 'banner-reply', 'Reply'));
    body.addEventListener('click', () => {
      $('top-banner').hidden = true;
      openConversation(key, true);
    });
    showTopBanner(body);
  }

  // ---------- One conversation ----------

  // addToHistory = true pushes a browser history entry, so the phone's
  // Back button returns to the chat list instead of leaving the app.
  function openConversation(key, addToHistory) {
    openChat = key;
    if (addToHistory) {
      history.pushState({ chat: key }, '');
    }
    const conversation = ChatStore.ensureConversation(key);
    ChatStore.markRead(key);
    closeSheets();
    renderChatHeader(conversation);
    composerText.placeholder = 'Message ' + shortName(ChatStore.titleOf(key));
    showScreen('chat');
    $('conn-banner').dataset.kind = '';
    renderConnBanner();
    renderMessages();
    requestHistory(key);
  }

  // ---------- History ----------

  // Asks the server for this chat's past messages, so a second phone (or a
  // cleared browser) sees the whole chat. The answer arrives in handleHistory.
  function requestHistory(key) {
    if (DEMO || me === null) return;
    const id = ChatStore.isGroupKey(key)
      ? Net.history(null, ChatStore.titleOf(key))
      : Net.history(key);
    historyRequests.set(id, key);
  }

  // Asks for the newest messages of ALL my chats at once (no "to", no "group").
  // Each item has "to" or "group", so handleHistory files it under its own chat.
  const ALL_CHATS = '*';
  function requestAllHistory() {
    if (DEMO || me === null || connection !== 'online') return;
    historyRequests.set(Net.history(null, null), ALL_CHATS);
  }

  // The answer: one "history" message whose text is a JSON list, oldest first.
  // Messages already on this phone are skipped (same id); the rest go in by time.
  function handleHistory(answer) {
    const key = historyRequests.get(answer.id);
    historyRequests.delete(answer.id);
    if (key === undefined) return;
    let list;
    try {
      list = JSON.parse(answer.text);
    } catch (err) {
      return; // not a list: keep what we have
    }
    if (!Array.isArray(list)) return;
    if (key === ALL_CHATS) {
      mergeAllChats(list);
      return;
    }
    mergeChat(key, list);
  }

  // One chat's history: the messages go in, then the screen is drawn again.
  function mergeChat(key, list) {
    const incoming = [];
    for (const item of list) {
      if (!item || typeof item.id !== 'string' || typeof item.text !== 'string') continue;
      const message = {
        id: item.id, from: item.from, to: item.to, group: item.group,
        text: item.text, timestamp: Number(item.timestamp) || 0, mine: item.from === me,
      };
      if (message.mine) {
        message.status = 'sent'; // stored on the server; whether it reached them is not in the history
        message.sentAt = message.timestamp;
      }
      // The first message of a group is "<name> created the group with ...".
      const conversation = ChatStore.ensureConversation(key);
      if (ChatStore.isGroupKey(key) && !conversation.createdBy && incoming.length === 0
          && message.text.startsWith(message.from + ' created the group with ')) {
        const members = message.text.slice((message.from + ' created the group with ').length)
          .split(',').map((name) => name.trim()).filter((name) => name !== '');
        if (members.includes(message.from)) {
          ChatStore.setGroupInfo(key, message.from, members);
          message.system = true;
        }
      }
      incoming.push(message);
    }
    if (ChatStore.mergeHistory(key, incoming) === 0) return;
    redrawAfterHistory(key);
  }

  // Every chat's history at once: sorted into chats by "to" / "group" (my own
  // one-to-one messages go under "to", theirs under "from"), then merged per chat.
  function mergeAllChats(list) {
    const perChat = new Map(); // key -> items, oldest first (Java: LinkedHashMap)
    for (const item of list) {
      if (!item || typeof item.from !== 'string') continue;
      let key;
      if (typeof item.group === 'string' && item.group !== '') key = ChatStore.groupKey(item.group);
      else if (item.from === me && typeof item.to === 'string') key = item.to;
      else if (item.to === me) key = item.from;
      else continue; // not one of my chats
      if (!perChat.has(key)) perChat.set(key, []);
      perChat.get(key).push(item);
    }
    for (const [key, items] of perChat) mergeChat(key, items);
  }

  // Draws whatever shows this chat after its history changed.
  function redrawAfterHistory(key) {
    if (openChat === key && !screens.chat.hidden) {
      // Keep the reader where they were: same distance from the bottom.
      const fromBottom = messageList.scrollHeight - messageList.scrollTop;
      const nearBottom = isNearBottom();
      renderChatHeader(ChatStore.ensureConversation(key));
      renderMessages(true);
      if (!nearBottom) messageList.scrollTop = messageList.scrollHeight - fromBottom;
      else scrollToBottom();
    } else if (!screens.list.hidden) {
      renderList();
    }
  }

  function renderChatHeader(conversation) {
    const group = conversation.group === true;
    const avatar = $('chat-avatar');
    avatar.className = 'avatar md' + (group ? ' group' : '');
    fillAvatar(avatar, ChatStore.titleOf(conversation.key), conversation.createdBy);
    // While this phone is offline, who else is online is unknown.
    const online = !group && connection === 'online' && isOnline(conversation.key);
    if (FEATURES.presence && !group && !online) avatar.classList.add('away');
    if (online) avatar.append(make('span', 'presence'));

    $('chat-title').textContent = ChatStore.titleOf(conversation.key);
    const sub = $('chat-sub');
    sub.replaceChildren();
    if (group && conversation.members) {
      const others = conversation.members.filter((name) => name !== me);
      sub.append(make('span', null, Util.listNames(['you'].concat(others))));
      if (FEATURES.presence) {
        const count = conversation.members.filter((name) => name === me || isOnline(name)).length;
        sub.append(make('span', 'online', count + ' online'));
      }
    } else if (online) {
      sub.append(make('span', 'online', 'Online now'));
    }
    sub.hidden = sub.childElementCount === 0;

    const details = $('details-button');
    details.setAttribute('aria-label', group ? 'Group members' : 'Chat details');
    details.querySelector('.icon-info').toggleAttribute('hidden', group);
    details.querySelector('.icon-members').toggleAttribute('hidden', !group);
  }

  $('back-button').addEventListener('click', () => history.back());

  // Fires when the user goes Back (button or phone gesture).
  window.addEventListener('popstate', (event) => {
    if (me === null) return;
    if (event.state && event.state.chat) {
      openConversation(event.state.chat, false);
    } else {
      showList();
    }
  });

  // Draws every message of the open chat. keepPlace = true keeps the reader
  // where they were (used after an ack or when a sheet closes); otherwise the
  // list jumps to the newest message (opening a chat, sending).
  function renderMessages(keepPlace) {
    const conversation = ChatStore.ensureConversation(openChat);
    const group = conversation.group === true;
    const oldTop = messageList.scrollTop;
    const wasNearBottom = isNearBottom();
    messageList.replaceChildren();
    let lastDay = null;
    let last = null;          // the message before this one, on the same day
    let tipTarget = null;
    const mineOnly = conversation.messages.filter((m) => m.mine);
    const lastMine = mineOnly.length > 0 ? mineOnly[mineOnly.length - 1] : null;
    const firstNew = catchUp !== null && !inReplay() ? catchUp.first[openChat] : undefined;

    conversation.messages.forEach((message, index) => {
      const day = Util.dayLabel(message.timestamp);
      // "created the group": a centred note, never a bubble. As the first message
      // it goes in the day label, as on the board; anywhere else on its own line.
      if (message.system) {
        if (index === 0 && conversation.createdBy) {
          messageList.append(makeDayLabel(day, conversation, true));
        } else {
          if (day !== lastDay) messageList.append(makeDayLabel(day, conversation, false));
          const note = make('li', 'day-block');
          note.append(make('span', 'system-note', groupNote(conversation)));
          messageList.append(note);
        }
        lastDay = day;
        last = null;
        return; // like "continue" in a Java for-each loop
      }
      if (day !== lastDay) {
        messageList.append(makeDayLabel(day, conversation, lastDay === null));
        lastDay = day;
        last = null;
      }
      if (message.id === firstNew) {
        messageList.append(make('li', 'new-since', 'New since ' + Util.time(catchUp.since)));
      }
      const item = makeMessage(message, group);
      // Spacing, as in the boards: a group adds room when the talk switches
      // between my side and theirs; a chat with one person adds room after a pause.
      if (group) {
        if (last === null || last.mine !== message.mine) item.classList.add('group-turn');
      } else if (last !== null && message.timestamp - last.timestamp >= PAUSE_MS) {
        item.classList.add('pause');
      }
      messageList.append(item);
      const noted = message.mine && appendNotes(message, message === lastMine);
      if (message.mine && message.status !== 'failed') tipTarget = noted ? null : item;
      last = message;
    });

    renderConnBanner(); // "2 messages will send" follows the messages

    const showTip = !group && tipTarget !== null && !tipSeen();
    messageList.classList.toggle('has-tip', showTip);
    if (showTip) addTip(tipTarget);
    if (keepPlace && !wasNearBottom) {
      messageList.scrollTop = oldTop;
    } else {
      scrollToBottom();
    }
  }

  // The lines under one of my messages:
  //  - Not sent: the server's reason in words (and "Did you mean ...?" in demo data);
  //  - Waiting for the recipient: on my newest message, if the server stored it
  //    because they were offline, with what ◷, ✓ and ✓✓ mean.
  // Returns true if it added a note (the "Tap a message" tip then goes elsewhere).
  function appendNotes(message, newest) {
    if (message.status === 'failed') {
      const reason = reasonInWords(message.reason);
      if (reason === '') return false;
      const note = make('li', 'bubble-note', reason);
      if (message.suggest) {
        const link = make('button', 'link-button press', message.suggest);
        link.type = 'button';
        link.addEventListener('click', () => openConversation(message.suggest, true));
        const ask = make('span', 'nowrap');
        ask.append(link, '?');
        note.append(' Did you mean ', ask);
      }
      messageList.append(note);
      return true;
    }
    if (message.waitingNote) {
      messageList.append(make('li', 'bubble-note', message.waitingNote));
    } else if (newest && message.queued && message.status === 'sent') {
      messageList.append(make('li', 'bubble-note', message.group
        ? 'Someone in the group was offline when you sent this. The server delivers it when their phone connects.'
        : message.to + ' was offline when you sent this. The server delivers it when their phone connects.'));
    } else {
      return false;
    }
    if (newest && !message.group) messageList.append(makeTickLegend()); // a group shows no tick key, as on the board
    return true;
  }

  function makeTickLegend() {
    const legend = make('li', 'inner tick-legend');
    const rows = [['sending', 'Sending, not on the server yet'], ['sent', 'Stored on the server'],
      ['delivered', 'Delivered to their phone']];
    for (const [status, text] of rows) {
      const row = make('div');
      const tick = makeTick(status);
      tick.removeAttribute('role');
      tick.removeAttribute('aria-label');
      row.append(tick, text);
      legend.append(row);
    }
    return legend;
  }

  // The server's error texts (server/core.js), said in plain words.
  function reasonInWords(text) {
    if (!text) return '';
    let match = /^Missing or empty field: (\w+)/.exec(text) || /^Missing field: (\w+)/.exec(text);
    if (match) return 'The server turned it down: the "' + match[1] + '" field was missing.';
    if (/^Unsupported type/.test(text)) return 'The server does not accept this kind of message.';
    if (text === 'Give exactly one of "to" or "group"') {
      return 'The server turned it down: a message needs one person or one group to go to.';
    }
    if (text === 'Recipient does not exist') return 'Nobody with this name has joined.';
    if (text === 'Group does not exist') return 'This group is not on the server any more.';
    if (text === 'You are not a member of this group') return 'You are not in this group.';
    if (text === 'id already used by another user') {
      return 'The server already has a message with this id from someone else, so it refused this one.';
    }
    if (text.startsWith('The ') || text.startsWith('Nobody ')) return text; // already in words
    return 'The server said: ' + text;
  }

  // "ali created the group and added you, yassin and sara" (the board's words),
  // built from the member list the server sent in its "created the group" message.
  function groupNote(conversation) {
    const creator = conversation.createdBy === me ? 'You' : conversation.createdBy;
    const added = (conversation.members || [])
      .filter((name) => name !== conversation.createdBy)
      .map((name) => (name === me ? 'you' : name));
    return creator + ' created the group and added ' + Util.listNames(added);
  }

  // "Today" (or a date). In a group, the first day also says who made the group.
  function makeDayLabel(day, conversation, first) {
    if (!conversation.group || !first || !conversation.createdBy) {
      return make('li', 'day-pill', day);
    }
    const block = make('li', 'day-block');
    block.append(make('span', 'day-chip', day), make('br'), make('span', 'system-note', groupNote(conversation)));
    return block;
  }

  // The server tells every member about a new group with a normal group message:
  // "ali created the group with ali, amr, yassin". Returns the member list, or null
  // if this is not that message. Only the first message of a group we know nothing
  // about counts, so a member cannot rewrite the list by typing the same words.
  function readCreation(message) {
    if (!message.group) return null;
    const known = ChatStore.listConversations().find((c) => c.key === ChatStore.keyOf(message));
    if (known && (known.createdBy || known.messages.length > 0)) return null;
    const prefix = message.from + ' created the group with ';
    if (!message.text.startsWith(prefix)) return null;
    const members = message.text.slice(prefix.length).split(',').map((name) => name.trim()).filter((name) => name !== '');
    return members.includes(message.from) ? members : null;
  }

  // Puts the message text in an element. Text between backticks is shown as
  // code; everything goes in with textContent, never as HTML.
  function fillText(element, text) {
    const parts = text.split(/`([^`\n]+)`/);
    parts.forEach((part, index) => {
      if (index % 2 === 1) element.append(make('span', 'code-inline', part));
      else if (part !== '') element.append(document.createTextNode(part));
    });
  }

  // The inside of a bubble: (sender name), text, time and ticks.
  function fillBubble(bubble, message, showSender) {
    if (showSender) {
      const sender = make('div', 'sender', message.from);
      sender.style.color = Util.nameColor(message.from);
      bubble.append(sender);
    }
    const text = make('div', 'text');
    text.dir = 'auto'; // Arabic text flows right-to-left, English left-to-right
    fillText(text, message.text);
    bubble.append(text);

    const meta = make('div', 'meta', Util.time(message.timestamp));
    if (message.mine) {
      if (message.status === 'failed') {
        meta.append(make('span', null, 'Not sent. Tap to retry'));
        if (message.reason) bubble.title = message.reason;
      } else if (message.deliveredTo !== undefined && message.deliveredTo < message.memberCount) {
        // A group message some members' phones have not confirmed yet; ✓✓ once all have.
        meta.classList.add('group-meta');
        meta.append(make('span', 'delivered-pill', 'Delivered to ' + message.deliveredTo + ' of ' + message.memberCount));
      } else {
        meta.append(makeTick(message.status));
      }
    }
    bubble.append(meta);
  }

  // One message as a list item. My messages are buttons: tap one to see its
  // trip, or to send it again if it failed.
  function makeMessage(message, group) {
    const item = make('li', 'msg');
    item.dataset.id = message.id;

    if (!message.mine) {
      const bubble = make('div', 'bubble theirs');
      if (group) {
        item.classList.add('group-row');
        const avatar = make('span', 'avatar xs');
        fillAvatar(avatar, message.from);
        item.append(avatar);
      }
      fillBubble(bubble, message, group);
      item.append(bubble);
      return item;
    }

    const failed = message.status === 'failed';
    const bubble = make('button', 'bubble mine press' + (failed ? ' failed' : ''));
    bubble.type = 'button';
    fillBubble(bubble, message, false);
    bubble.addEventListener('click', () => {
      if (failed) resend(message);
      else openTrip(message.id);
    });
    item.append(bubble);
    return item;
  }

  // Re-draws one message after its status changed (cheaper than re-drawing all).
  function refreshBubble(message) {
    if (message === null || openChat === null) return;
    const old = messageList.querySelector('[data-id="' + CSS.escape(message.id) + '"]');
    if (old !== null) {
      renderMessages(true);
    }
  }

  function scrollToBottom() {
    messageList.scrollTop = messageList.scrollHeight;
  }

  function isNearBottom() {
    return messageList.scrollHeight - messageList.scrollTop - messageList.clientHeight < 80;
  }

  // ---------- "Tap a message to see its trip" ----------

  function tipSeen() {
    if (tipDismissed) return true;
    if (DEMO) return false;
    try {
      return localStorage.getItem(TIP_KEY) === '1';
    } catch (err) {
      return true; // cannot remember it, so do not show it on every visit
    }
  }

  function dismissTip() {
    tipDismissed = true;
    if (!DEMO) {
      try { localStorage.setItem(TIP_KEY, '1'); } catch (err) { /* ignore */ }
    }
  }

  // Rings the message and hangs the tip under it.
  function addTip(item) {
    item.querySelector('.bubble').classList.add('selected');
    const tip = make('div', 'tip');
    tip.id = 'trip-tip';
    tip.setAttribute('role', 'tooltip');
    item.querySelector('.bubble').setAttribute('aria-describedby', 'trip-tip');
    const arrow = make('span', 'tip-arrow');
    arrow.setAttribute('aria-hidden', 'true');
    const ok = make('button', 'tip-ok press', 'Got it');
    ok.type = 'button';
    ok.addEventListener('click', () => {
      dismissTip();
      renderMessages(true);
    });
    tip.append(arrow, make('span', 'tip-text', 'Tap a message to see its trip'), ok);
    item.append(tip);
  }

  // ---------- Message trip sheet ----------

  let tripMessage = null;

  // The send message exactly as net.js builds it, in the same key order.
  // net.js does not tell us the timestamp it used, so the one here can be
  // 1 ms off; the shape and the byte count are the same.
  function frameOf(message) {
    return {
      type: 'send', id: message.id, from: me, to: message.to, group: message.group,
      timestamp: message.timestamp, text: message.text,
    };
  }

  function encoded(message, fmt) {
    const protocol = fmt === 'pipe' ? window.PipeProtocol : window.JsonProtocol;
    return protocol.encode(frameOf(message));
  }

  function openTrip(id) {
    const message = ChatStore.findMessage(id);
    if (message === null) return;
    dismissTip();
    renderTrip(message);
    selectFormat($('wire-format'), message.format || format);
    renderWire(message.format || format);
    tripSheet.hidden = false;
    hideMessageBanner();
    sheetOpened(tripSheet);
  }

  // Fills the trip sheet for one message. Called again while it is open when a
  // receipt arrives, so "phone confirmed" appears without closing it.
  function renderTrip(message) {
    tripMessage = message;

    // The message, ringed, above the dimmed chat.
    const top = $('trip-bubble');
    const copy = make('div', 'bubble mine selected');
    fillBubble(copy, message, false);
    top.replaceChildren(copy);

    // The steps: what this phone measured, plus the server's times in full mode.
    const trip = FEATURES.tripDetails === 'full' ? message.trip : undefined;
    const sentAt = message.sentAt || message.timestamp;
    const steps = [{ title: 'Sent from your phone', time: Util.timeExact(sentAt) }];
    const storedMs = trip ? trip.storedMs : (message.ackedAt ? message.ackedAt - message.sentAt : null);
    let footer = null;
    if (message.duplicateAt || (trip && trip.duplicate)) {
      // Sent twice, shown once: the first ack was lost, net.js sent the same
      // message again (same id), and the server answered "duplicate".
      // The phone does not know when the server stored it, why the ack was lost,
      // or exactly when it resent; full mode has those from the server.
      const twice = trip ? trip.duplicate : null;
      if (twice) steps.push({ title: 'Stored on the server', time: Util.timeExact(twice.storedAt) });
      steps.push({ title: twice ? 'Ack lost (' + twice.cause + ')' : 'Ack lost', warn: true });
      steps.push({ title: 'No ack in 5 s, sent again', time: twice ? Util.timeExact(twice.resentAt) : '', warn: true });
      steps.push({
        title: 'Server already had it, acked again and ignored the copy',
        time: Util.timeExact(twice ? twice.duplicateAt : message.duplicateAt),
      });
      footer = make('div', 'step-foot');
      footer.append('Both tries carried the same id, ', make('span', 'mono', shortId(message.id)), ', so the server kept one.');
    } else if (storedMs !== null) {
      steps.push({ title: 'Stored on the server', time: '+' + storedMs + ' ms', note: 'The server acked it, so your phone stopped resending.' });
    }
    if (trip && trip.pushedMs !== undefined) {
      steps.push({ title: 'Pushed to ' + message.to + '\'s phone', time: '+' + trip.pushedMs + ' ms', note: trip.pushedNote });
      steps.push({
        title: message.to + '\'s phone confirmed',
        time: '+' + trip.confirmedMs + ' ms',
        note: 'Delivered ' + (trip.pushedMs + trip.confirmedMs) + ' ms after the server stored it. This is when you see ✓✓.',
      });
    } else if (!trip) {
      // What this phone heard: the server's ack said "delivered" (it pushed the
      // message at once), and later the receipt (their phone confirmed it).
      if (message.group) {
        if (message.deliveredTo !== undefined) {
          steps.push({
            title: 'Delivered to ' + message.deliveredTo + ' of ' + message.memberCount,
            time: Util.timeExact(message.confirmedAt),
            note: message.deliveredTo >= message.memberCount
              ? 'Every member\'s phone confirmed it. This is when you see ✓✓.'
              : 'The others get it when their phones connect.',
          });
        }
      } else {
        // ✓✓ shows at the push when the server pushed it at once, otherwise at the receipt.
        if (message.pushed && message.ackedAt) {
          steps.push({ title: 'Pushed to ' + message.to + '\'s phone', time: Util.timeExact(message.ackedAt), note: 'Their phone was online, so the server sent it on at once. This is when you see ✓✓.' });
        }
        if (message.confirmedAt) {
          steps.push({
            title: message.to + '\'s phone confirmed',
            time: Util.timeExact(message.confirmedAt),
            note: 'Delivered ' + Math.max(0, message.confirmedAt - sentAt) + ' ms after you sent it.'
              + (message.pushed ? '' : ' This is when you see ✓✓.'),
          });
        }
      }
    }
    renderSteps(steps, footer);

    // "81 ms end to end. 139 bytes as JSON." (only the bytes without the server's times)
    const sentFormat = message.format || format;
    const summary = $('trip-summary');
    summary.replaceChildren();
    if (trip && trip.pushedMs !== undefined) {
      summary.append(make('strong', null, (trip.storedMs + trip.pushedMs + trip.confirmedMs) + ' ms'), ' end to end. ');
    } else if (!trip && !message.group && message.confirmedAt && message.pushed) {
      summary.append(make('strong', null, Math.max(0, message.confirmedAt - sentAt) + ' ms'), ' end to end. ');
    }
    summary.append(make('strong', null, Util.byteLength(encoded(message, sentFormat)) + ' bytes'),
      ' as ' + FORMAT_NAMES[sentFormat] + '.');
  }

  // "amr-1765309327410-13" -> "amr-…-13": who sent it and the counter.
  function shortId(id) {
    return id.replace(/^(.+)-\d+-(\d+)$/, '$1-…-$2');
  }

  function renderSteps(steps, footer) {
    const box = $('trip-steps');
    box.replaceChildren();
    steps.forEach((step, index) => {
      const last = index === steps.length - 1;
      const row = make('div', 'step' + (last ? ' last' : '') + (step.warn ? ' warn' : ''));
      const rail = make('div', 'step-rail');
      rail.append(make('span', 'step-dot'));
      if (!last) rail.append(make('span', 'step-line'));
      const body = make('div', 'step-body');
      const head = make('div', 'step-head');
      head.append(make('strong', null, step.title), make('span', 'step-time', step.time));
      body.append(head);
      if (step.note) body.append(make('div', 'step-note', step.note));
      row.append(rail, body);
      box.append(row);
    });
    if (footer) box.append(footer);
  }

  // Splits an encoded Pipe line into its fields, keeping the escapes as they
  // were sent ("a\|b" stays one field). Like String.split("|") but escape-aware.
  function pipeFields(line) {
    const fields = [];
    let current = '';
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '\\') {
        current += line[i] + (line[i + 1] || '');
        i++;
      } else if (line[i] === '|') {
        fields.push(current);
        current = '';
      } else {
        current += line[i];
      }
    }
    fields.push(current);
    return fields;
  }

  // A no-wrap piece of the frame. The piece holding the message text ("free")
  // may wrap inside when it is longer than a whole line.
  function segment(free) {
    return make('span', free ? 'seg free' : 'seg');
  }

  function colored(className, text) {
    return make('span', className, text);
  }

  // Shows the real encoded frame. Lines break only after a comma (JSON) or a
  // pipe (Pipe): every piece is a no-wrap segment with a <wbr> between.
  function renderWire(fmt) {
    const message = tripMessage;
    const pre = $('wire-frame');
    pre.className = 'wire ' + fmt;
    pre.replaceChildren();
    const line = encoded(message, fmt);

    if (fmt === 'json') {
      const object = JSON.parse(line);
      const keys = Object.keys(object);
      keys.forEach((key, index) => {
        const seg = segment(key === 'text');
        if (index === 0) seg.append('{');
        seg.append(colored('c-key', JSON.stringify(key)), ':');
        const value = object[key];
        if (typeof value === 'string') seg.append(colored('c-str', JSON.stringify(value)));
        else seg.append(JSON.stringify(value));
        seg.append(index === keys.length - 1 ? '}' : ',');
        if (index > 0) pre.append(make('wbr'));
        pre.append(seg);
      });
      $('wire-caption').textContent = Util.byteLength(line) + ' bytes.';
    } else {
      const fields = pipeFields(line);
      fields.forEach((field, index) => {
        const last = index === fields.length - 1;
        const seg = segment(last);
        if (index === 0) seg.append(colored('c-str', field));
        else seg.append(field);
        if (!last) seg.append(colored('c-sep', '|'));
        if (index > 0) pre.append(make('wbr'));
        pre.append(seg);
      });
      // The group field is the 5th; for a message to one person it is empty.
      const groupEmpty = fields[4] === '';
      $('wire-caption').textContent = Util.byteLength(line) + ' bytes. Seven fields, always in the same order.'
        + (groupEmpty ? ' The empty field is the group.' : '');
    }
  }

  for (const button of $('wire-format').querySelectorAll('button')) {
    button.addEventListener('click', () => {
      selectFormat($('wire-format'), button.dataset.format);
      renderWire(button.dataset.format);
    });
  }

  function closeTrip() {
    tripSheet.hidden = true;
    tripMessage = null;
    if (openChat !== null && !screens.chat.hidden) renderMessages(true);
  }

  // ---------- Sending ----------

  // key is a username, or "group:<name>" for a group chat.
  function sendText(key, text) {
    const now = Clock.now();
    if (DEMO) {
      // Demo mode has no server: the message is "stored" and delivered right away.
      const id = 'amr-demo-' + now + '-' + Math.random().toString(36).slice(2, 6);
      ChatStore.addOutgoing(id, key, text, now, format);
      ChatStore.updateStatus(id, 'delivered', null, { ackedAt: now + DEMO.rttMs });
    } else {
      // net.js queues it and resends every 5 s until the server acks.
      const id = ChatStore.isGroupKey(key)
        ? Net.send(null, text, ChatStore.titleOf(key))
        : Net.send(key, text);
      ChatStore.addOutgoing(id, key, text, now, format);
    }
    if (openChat === key) {
      renderMessages();
    }
  }

  // A failed message is removed and sent again as a new message (new id),
  // because net.js gives every send a fresh id.
  function resend(message) {
    ChatStore.removeMessage(message.id);
    sendText(message.group ? ChatStore.groupKey(message.group) : message.to, message.text);
  }

  composer.addEventListener('submit', (event) => {
    event.preventDefault();
    const text = composerText.value.trim();
    if (text === '' || openChat === null) return;
    composerText.value = '';
    autoGrow();
    sendText(openChat, text);
    composerText.focus();
  });

  // On a laptop keyboard, Enter sends and Shift+Enter makes a new line.
  // On a phone (touch screen), Enter always makes a new line; use the Send button.
  const isTouch = window.matchMedia('(pointer: coarse)').matches;
  composerText.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !isTouch) {
      event.preventDefault();
      composer.requestSubmit();
    }
  });

  // The text box grows with its content (up to the max-height set in CSS).
  function autoGrow() {
    composerText.style.height = 'auto';
    composerText.style.height = Math.max(44, composerText.scrollHeight + 2) + 'px';
  }
  composerText.addEventListener('input', autoGrow);

  // ---------- Phone keyboard ----------

  // Safari on iPhone (and Chrome on Android) do not shrink the page when the
  // on-screen keyboard opens: 100dvh stays the full height, so the message box
  // would sit behind the keyboard. visualViewport is the part of the page that
  // is really visible. While the keyboard is open, the screens take that height
  // (--app-h in app.css), so the message box sits right above the keyboard.
  // Like listening for a window resize in JavaFX.
  const viewport = window.visualViewport;
  let fullHeight = viewport ? viewport.height : 0; // the visible height with no keyboard
  function fitToKeyboard() {
    if (!viewport) return;
    const typing = document.activeElement !== null && document.activeElement.matches('input, textarea');
    if (!typing) fullHeight = Math.max(fullHeight, viewport.height);
    // More than 80 px less than the full height while typing and not
    // pinch-zoomed: that is the keyboard.
    const keyboardOpen = typing && fullHeight - viewport.height > 80 && viewport.scale < 1.01;
    const root = document.documentElement;
    if (keyboardOpen) {
      const fromBottom = messageList.scrollHeight - messageList.scrollTop - messageList.clientHeight;
      root.style.setProperty('--app-h', viewport.height + 'px');
      root.classList.add('kb-open');
      window.scrollTo(0, 0); // iOS scrolled the page to show the field; the screen now fits instead
      if (fromBottom < 80) scrollToBottom(); // keep the newest message in view
    } else if (root.classList.contains('kb-open')) {
      root.style.removeProperty('--app-h');
      root.classList.remove('kb-open');
    }
  }
  if (viewport) {
    viewport.addEventListener('resize', fitToKeyboard);
    viewport.addEventListener('scroll', fitToKeyboard);
  }

  // ---------- Messages from the network ----------

  // net.js calls this for every ack, error and deliver it receives.
  // info.tries: how many times net.js sent the message this ack or error answers.
  function handleNetMessage(message, info) {
    const kind = info ? info.kind : message.type;
    if (kind === 'register' || kind === 'hello') {
      if (message.type === 'error') handleAuthError(message);
      else if (kind === 'hello') handleAck(message);
      return; // a "registered" ack needs nothing: net.js logs in next
    }
    if (message.type === 'history') {
      handleHistory(message);
    } else if (message.type === 'deliver') {
      handleDeliver(message);
    } else if (pendingGroups.has(message.id)) {
      handleGroupAnswer(message);
    } else if (message.type === 'ack') {
      handleAck(message);
    } else if (message.type === 'error') {
      handleError(message);
    }
  }

  // A group message belongs to the group's chat, not to the sender's own chat.
  function handleDeliver(message) {
    const key = ChatStore.keyOf(message);
    const isOpen = openChat === key && document.visibilityState === 'visible';
    const members = readCreation(message);
    if (ChatStore.hasMessage(message.id)) {
      return; // already have it (replayed after a reconnect)
    }
    if (members !== null) ChatStore.setGroupInfo(key, message.from, members);
    if (!ChatStore.addIncoming(message, isOpen, members !== null ? { system: true } : null)) {
      return;
    }
    // Replayed by the server after a reconnect: arrives just after the hello and
    // was sent before it. A message sent after we connected is new, not replayed.
    if (inReplay() && message.timestamp < catchUp.at) {
      catchUp.counts[key] = (catchUp.counts[key] || 0) + 1;
      if (catchUp.first[key] === undefined) catchUp.first[key] = message.id;
    } else if (openChat !== key && screens.login.hidden && !sheetOpen()) {
      // Not over a sheet: a sheet is modal, and the unread badge still counts it.
      const conversation = ChatStore.ensureConversation(key);
      showMessageBanner(key, message, members !== null ? groupNote(conversation) : null);
    }
    if (openChat === key) {
      renderMessages(true); // keeps the user's place if they scrolled up to read older messages
    } else if (!screens.list.hidden) {
      renderList();
    }
  }

  // Server ack texts: "hello <name>" (answer to our hello), "delivered" (pushed
  // to the recipient's phone right away), "queued" (recipient offline, stored for
  // later), "duplicate" (the server already had this id: our first ack was lost).
  // Later, a receipt: the recipient's phone confirmed it. Same shape, from "server":
  // "delivered" for one person (told apart from the ack because the ack came first),
  // "delivered 2 of 3" for a group (2 of the 3 other members have it).
  function handleAck(ack) {
    const now = Date.now();
    if (typeof ack.text === 'string' && ack.text.startsWith('hello ')) {
      measureServer(); // the hello's own answer is slow (the server checks the password), so time a plain request
      readPresence();
      // Every chat and group from the server, so a fresh phone shows them too. Asked
      // after the replay window: what was missed while offline arrives first as
      // normal messages (unread counts, "New since"); the history only fills gaps.
      setTimeout(requestAllHistory, REPLAY_WINDOW_MS);
      // The server now replays what waited for me. "New since" counts from the
      // drop, or after a reload from when this phone was last online.
      startCatchUp(downSince || seenAt);
      downSince = 0;
      seenAt = now;
      saveSession();
      savePassword(); // the password worked: a reload in this tab may reuse it
      if (loginPending) {
        loginPending = false;
        setLoginBusy(false);
        showUnreachable(false);
        enterApp();
      }
      renderConnection();
      return;
    }
    const message = ChatStore.findMessage(ack.id);
    if (message === null || !message.mine) {
      return;
    }
    let status = message.status;
    const extra = {};
    const groupReceipt = /^delivered (\d+) of (\d+)$/.exec(ack.text || '');
    if (groupReceipt) {
      // A group member's phone confirmed it: ✓✓ once every member has it.
      extra.deliveredTo = Number(groupReceipt[1]);
      extra.memberCount = Number(groupReceipt[2]);
      extra.confirmedAt = now;
      if (extra.deliveredTo >= extra.memberCount) status = 'delivered';
      else if (status !== 'delivered') status = 'sent';
    } else if (ack.text === 'delivered' && message.ackedAt && !message.group) {
      // The receipt: their phone confirmed it (it may have waited while they were offline).
      status = 'delivered';
      if (!message.confirmedAt) extra.confirmedAt = now;
    } else if (ack.text === 'delivered') {
      // The server's ack: it pushed the message to every recipient's phone just now.
      // A group stays ✓ until the members' phones confirm ("Delivered to N of M").
      extra.pushed = true;
      status = message.group ? (status === 'delivered' ? status : 'sent') : 'delivered';
    } else if (ack.text === 'queued') {
      if (status !== 'delivered') status = 'sent';
    } else if (ack.text === 'duplicate') {
      if (status === 'sending' || status === 'failed') status = 'sent';
    }
    if (ack.text === 'queued') extra.queued = true;     // recipient was offline: "Waiting for the recipient"
    if (ack.text === 'duplicate' && !message.duplicateAt) {
      extra.duplicateAt = now;                           // first ack lost, resent: "Sent twice, shown once"
    }
    if (!message.ackedAt) {
      extra.ackedAt = now;
      // A first ack within the resend time is a fair round-trip measurement.
      if (now - message.sentAt < 5000) {
        rttMs = now - message.sentAt;
        if (!screens.list.hidden) renderStatus();
      }
    }
    if (status !== message.status || Object.keys(extra).length > 0) {
      const updated = ChatStore.updateStatus(ack.id, status, status === 'failed' ? message.reason : null, extra);
      refreshBubble(updated);
      if (tripMessage !== null && tripMessage.id === ack.id && !tripSheet.hidden) renderTrip(updated);
    }
    if (!screens.list.hidden) renderList();
  }

  // The server's answer to our create-group: an ack ("delivered" or "queued":
  // whether every member's phone got the news yet; "duplicate": a resend, our
  // first copy made the group and only its ack was lost) or an error.
  function handleGroupAnswer(answer) {
    const request = pendingGroups.get(answer.id);
    pendingGroups.delete(answer.id);
    const waiting = creatingId === answer.id;
    if (waiting) creatingId = null;
    if (answer.type === 'ack') {
      const key = ChatStore.groupKey(request.name);
      ChatStore.setGroupInfo(key, me, request.members);
      ChatStore.addIncoming({
        id: answer.id, from: me, group: request.name, timestamp: request.at,
        text: me + ' created the group with ' + request.members.join(', '),
      }, true, { system: true }); // my own news: never unread
      if (waiting && !newChatSheet.hidden) openConversation(key, true);
      else if (!screens.list.hidden) renderList();
      return;
    }
    const reason = groupReasonInWords(answer.text, request.name);
    if (waiting && !newChatSheet.hidden) {
      showError($('group-error'), reason);
      renderPeoplePick();
    } else {
      showToast(reason);
    }
  }

  // The server's create-group errors (server/core.js), in plain words.
  function groupReasonInWords(text, name) {
    if (text === 'Group already exists') return 'A group called "' + name + '" already exists. Pick another name.';
    const match = /^User does not exist: (.+)$/.exec(text || '');
    if (match) return 'Nobody called "' + match[1] + '" has joined.';
    if (text === 'A group needs at least one other member') return 'Pick at least one person.';
    return reasonInWords(text);
  }

  function handleError(error) {
    const message = error.id ? ChatStore.findMessage(error.id) : null;
    if (message !== null && message.mine && message.status !== 'delivered') {
      // Nobody has that name: suggest a close one ("Did you mean omar?").
      const suggest = error.text === 'Recipient does not exist' && message.to ? closestName(message.to) : null;
      refreshBubble(ChatStore.updateStatus(error.id, 'failed', error.text, { suggest: suggest }));
      return;
    }
    showToast(error.text || 'Server error');
  }

  // When the phone comes back to this tab, the open chat counts as read.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && openChat !== null) {
      ChatStore.markRead(openChat);
    }
  });

  // ---------- Start ----------

  applyFeatures();
  renderThemeButtons();

  if (DEMO) {
    startDemo();
  } else {
    startPresence(); // the log in card shows who is here, so this starts before logging in
    const session = loadSession();
    const known = session && typeof session.username === 'string' && checkName(session.username) === null;
    const saved = known ? loadPassword(session.username) : null;
    if (known) {
      loginTransport = session.transport === 'poll' ? 'poll' : 'ws';
      loginFormat = session.format === 'pipe' && loginTransport === 'ws' ? 'pipe' : 'json';
    }
    if (known && saved !== null) {
      // A reload in the same tab: log in again by itself.
      seenAt = typeof session.seenAt === 'number' ? session.seenAt : 0;
      startSession(session.username, loginFormat, false, { password: saved, transport: loginTransport });
    } else if (known) {
      // The app was closed: the name is filled in, the password is asked again.
      history.replaceState(null, '', location.pathname);
      loginName.value = session.username;
      showLogin();
      $('login-password').focus();
    } else {
      history.replaceState(null, '', location.pathname);
      showLogin();
    }
  }

  // Demo mode: opens the screen named in ?screen=..., filled like the design.
  function startDemo() {
    const screen = DEMO.screen;
    if (DEMO.states[screen]) {
      startDemoState(DEMO.states[screen]);
      return;
    }
    if (screen === 'login') {
      loginName.value = DEMO.me;
      $('login-password').value = 'secret123';
      showLogin();
      return;
    }
    startSession(DEMO.me, DEMO.format);
    if (screen === 'chat' || screen === 'trip') {
      openConversation('yassin', true);
      if (screen === 'trip') openTrip('amr-1765309387120-14');
    } else if (screen === 'group') {
      openConversation('group:Team 4 (CSEN503)', true);
    } else if (screen === 'newgroup') {
      openNewChat('group');
      $('group-name').value = DEMO.newGroup.name;
      groupPicks = new Set(DEMO.newGroup.picked);
      renderPeoplePick();
    }
  }

  // Demo mode: one of the real-world states, set up the way the network would
  // leave it, then drawn by the same functions the live app uses.
  function startDemoState(state) {
    tipDismissed = true; // the states are shown without the "Tap a message" tip
    if (state.login) {
      loginName.value = DEMO.me;
      showLogin();
      if (state.taken) {
        selectTab($('tab-create'), $('tab-login'));
        loginName.value = state.taken.name;
        showNameTaken(state.taken.name, state.taken.suggestions);
      } else {
        showUnreachable(true);
      }
      return;
    }
    if (state.conversations) DEMO.conversations = state.conversations;
    if (state.add) {
      for (const key of Object.keys(state.add)) {
        const messages = DEMO.conversations[key].messages;
        messages.push(state.add[key]);
        messages.sort((a, b) => a.timestamp - b.timestamp);
      }
    }
    startSession(DEMO.me, state.format || DEMO.format);
    if (state.loading) {
      listSettled = false;
      renderList();
    }
    if (state.net) {
      connection = 'offline';
      phoneOffline = state.net.phoneOffline === true;
      netInfo = { attempt: state.net.attempt || 0, retryInMs: state.net.retryInMs || 0 };
      downSince = Clock.now() - 60000;
      retryAt = Clock.now() + netInfo.retryInMs;
    }
    if (state.caughtUpSince) {
      const key = state.chat;
      const messages = DEMO.conversations[key].messages;
      catchUp = { since: state.caughtUpSince, until: 0, counts: { [key]: messages.length }, first: { [key]: messages[0].id }, shown: {} };
    }
    if (state.chat) openConversation(state.chat, true);
    if (state.trip) openTrip(state.trip);
    if (state.switched) showFormatBanner(state.switched);
    if (state.banner) showMessageBanner(state.banner.from, { text: state.banner.text });
  }

  // "amr" is already taken: needs accounts on the server (Create account), so for
  // now only demo mode shows it. Tapping a suggestion puts it in the field.
  function showNameTaken(name, suggestions) {
    loginName.classList.add('invalid');
    showError($('name-error'), '"' + name + '" is already taken.');
    const box = $('name-suggest');
    box.replaceChildren();
    for (const free of suggestions) {
      const chip = make('button', 'press', free);
      chip.type = 'button';
      chip.addEventListener('click', () => {
        loginName.value = free;
        loginName.classList.remove('invalid');
        showError($('name-error'), null);
        box.hidden = true;
      });
      box.append(chip);
    }
    box.hidden = false;
  }
})();
