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
  let format = 'json';        // current wire format: "json" or "pipe"
  let loginFormat = 'json';   // the format picked on the log in screen
  let connection = 'offline'; // last status from net.js: "connecting", "online", "offline"
  let everOnline = false;     // true after the first successful connect
  let onlineAt = 0;           // when the socket opened (hello was sent right then)
  let rttMs = null;           // last measured time to the server and back, in ms
  let openChat = null;        // key of the conversation on screen, or null
  let filter = 'all';         // chat list chips: "all", "people" or "groups"
  let groupPicks = new Set(); // people ticked in "New group" (Java: HashSet<String>)
  let tipDismissed = false;   // demo mode remembers "Got it" only until a reload
  let toastTimer = null;

  // ---------- Small helpers ----------

  function showScreen(name) {
    for (const key of Object.keys(screens)) {
      screens[key].hidden = key !== name;
    }
  }

  // Hides every part whose feature is off (data-feature="groups" and so on).
  // toggleAttribute, not .hidden: SVG icons have no .hidden property.
  function applyFeatures() {
    for (const element of document.querySelectorAll('[data-feature]')) {
      element.toggleAttribute('hidden', !FEATURES[element.dataset.feature]);
    }
  }

  // Returns an error text, or null if the name is acceptable.
  function checkName(name) {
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

  // Selects one option of a segmented control (a .track of buttons with
  // data-format): the chosen one becomes the raised .thumb, the others .off.
  function selectFormat(track, value) {
    for (const button of track.querySelectorAll('button[data-format]')) {
      const on = button.dataset.format === value;
      button.className = on ? 'thumb' : 'off';
      button.setAttribute('aria-checked', on ? 'true' : 'false');
    }
  }

  // Same for a two-button track whose buttons use aria-pressed (tabs).
  function selectTab(onButton, offButton) {
    onButton.className = 'thumb';
    onButton.setAttribute('aria-pressed', 'true');
    offButton.className = 'off';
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
    if (DEMO) return;
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify({ username: me, format: format }));
    } catch (err) { /* storage blocked: we just won't auto-login next time */ }
  }

  function loadSession() {
    try {
      return JSON.parse(localStorage.getItem(SESSION_KEY));
    } catch (err) {
      return null;
    }
  }

  // ---------- Presence (who is online; demo data until the server sends it) ----------

  // People who were online at the given time, not counting me.
  function onlinePeople(time) {
    if (!FEATURES.presence || !DEMO) return [];
    return DEMO.people.filter((p) => p.name !== DEMO.me && p.since !== null && p.since <= time);
  }

  function isOnline(name) {
    return onlinePeople(Clock.now()).some((p) => p.name === name);
  }

  // Everyone the app knows on this network (online or not), not counting me.
  function knownPeople() {
    if (!FEATURES.presence || !DEMO) return [];
    return DEMO.people.filter((p) => p.name !== DEMO.me);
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

  // Log in / Create account tabs (only with accounts). Only the button text changes for now.
  $('tab-login').addEventListener('click', () => {
    selectTab($('tab-login'), $('tab-create'));
    $('login-submit').textContent = 'Log in';
  });
  $('tab-create').addEventListener('click', () => {
    selectTab($('tab-create'), $('tab-login'));
    $('login-submit').textContent = 'Join the lamma';
  });

  // "3 people are here": who was online when this phone opened the log in screen.
  function renderLoginHere() {
    const card = $('login-here');
    const people = DEMO ? onlinePeople(DEMO.loginAt) : [];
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

  loginForm.addEventListener('submit', (event) => {
    event.preventDefault(); // stop the browser from reloading the page
    const name = loginName.value.trim();
    const problem = checkName(name);
    showError(loginError, problem);
    if (problem === null) {
      startSession(name, loginFormat);
    }
  });

  function showLogin() {
    selectFormat($('login-format'), loginFormat);
    renderLoginHere();
    showScreen('login');
  }

  // ---------- Session ----------

  function startSession(username, chosenFormat) {
    me = username;
    format = chosenFormat === 'pipe' ? 'pipe' : 'json';
    saveSession();
    $('me-name').textContent = me;
    selectFormat($('me-format'), format);

    if (DEMO) {
      ChatStore.loadMemory(DEMO.conversations);
      connection = 'online';
      everOnline = true;
      rttMs = DEMO.rttMs;
      showList();
      return;
    }

    ChatStore.load(me);
    Net.onStatus(handleNetStatus);
    Net.onMessage(handleNetMessage);
    Net.connect(me, format); // net.js sends "hello"; the server then replays anything I missed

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
    try { localStorage.removeItem(SESSION_KEY); } catch (err) { /* ignore */ }
    history.replaceState(null, '', location.pathname);
    location.reload();
  });

  // ---------- Connection status pill ----------

  function renderStatus() {
    const pill = $('status-pill');
    const online = connection === 'online';
    let word;
    let detail = '';
    if (online) {
      word = 'Online';
      detail = (rttMs !== null ? rttMs + ' ms to the server, ' : '') + 'sending ' + FORMAT_NAMES[format];
    } else if (connection === 'connecting') {
      word = everOnline ? 'Reconnecting…' : 'Connecting…';
    } else {
      word = 'You\'re offline.';
    }
    pill.classList.toggle('idle', !online);
    $('status-word').textContent = word;
    $('status-detail').textContent = detail;
    $('status-detail').hidden = detail === '';
  }

  function handleNetStatus(status) {
    if (status === 'online') {
      onlineAt = Date.now();
      everOnline = true;
    }
    connection = status;
    renderStatus();
  }

  // ---------- Chats screen ----------

  function greeting() {
    const hour = new Date(Clock.now()).getHours();
    const part = hour >= 5 && hour < 12 ? 'Good morning' : hour >= 12 && hour < 17 ? 'Good afternoon' : 'Good evening';
    return part + ', ' + me.charAt(0).toUpperCase() + me.slice(1);
  }

  function showList() {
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
    if (conversation.key.toLowerCase().includes(query)) return true;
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
    emptyList.hidden = all.length !== 0;
    document.title = (totalUnread > 0 ? '(' + totalUnread + ') ' : '') + 'lamma';
  }

  // ✓ and ✓✓ are drawn as SVG, so they look the same on every phone (as text
  // they fall back to different fonts). The drawings are fixed strings, never
  // user text. ◷ (sending) stays a text glyph.
  const TICK_SVG = {
    sent: '<svg class="tick-svg single" viewBox="0 0 7.6 6" aria-hidden="true"><path d="M1 3.2l1.8 1.8 3.8-4"/></svg>',
    delivered: '<svg class="tick-svg double" viewBox="0 0 14.6 6" aria-hidden="true"><path d="M1 3.2l1.8 1.8 3.8-4M8 3.2l1.8 1.8 3.8-4"/></svg>',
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
    const row = make('button', 'list-row');
    row.type = 'button';

    const avatar = make('span', conversation.group ? 'avatar group' : 'avatar');
    fillAvatar(avatar, conversation.key, conversation.createdBy);
    if (FEATURES.presence && !conversation.group && !isOnline(conversation.key)) {
      avatar.classList.add('away');
    }
    row.append(avatar);

    const main = make('span', 'list-row-main');
    main.append(make('span', 'list-row-name', conversation.key));
    const last = conversation.messages[conversation.messages.length - 1];
    const preview = make('span', 'list-row-preview');
    if (last === undefined) {
      preview.append(make('span', 'preview-text', 'No messages yet'));
    } else {
      // A chat with one person: my last message shows its ticks, or "Not sent".
      // A group: every message starts with who wrote it, "You:" for mine.
      let text = last.text.replace(/`/g, ''); // code marks only matter inside the chat
      if (conversation.group) {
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

  // "On this network": everyone known, online first in the order they joined.
  function renderOnlineRow() {
    if (!FEATURES.presence) return;
    const row = $('online-row');
    row.replaceChildren();
    const online = onlinePeople(Clock.now());
    $('online-count').textContent = online.length + ' online';
    for (const person of knownPeople()) {
      const here = online.includes(person);
      const button = make('button', here ? 'person' : 'person away');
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
        other.className = 'chip ' + (on ? 'thumb' : 'chip-off');
        other.setAttribute('aria-selected', on ? 'true' : 'false');
      }
      renderList();
    });
  }

  $('search').addEventListener('input', renderList);

  // ---------- Tab bar ----------

  $('tab-chats').addEventListener('click', (event) => event.preventDefault());
  $('tab-people').addEventListener('click', (event) => {
    event.preventDefault();
    openNewChat('person');
  });
  $('tab-me').addEventListener('click', (event) => {
    event.preventDefault();
    meSheet.hidden = false;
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

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeSheets();
  });

  // ---------- New chat sheet ----------

  $('new-chat-button').addEventListener('click', () => openNewChat('person'));

  function openNewChat(mode) {
    newChatName.value = '';
    $('group-name').value = '';
    groupPicks = new Set();
    showError(newChatError, null);
    setSheetMode(mode);
    newChatSheet.hidden = false;
    if (mode === 'person') newChatName.focus();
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
      const here = online.includes(person);
      const picked = groupPicks.has(person.name);
      const row = make('button', 'pick-row');
      row.type = 'button';
      row.setAttribute('role', 'checkbox');
      row.setAttribute('aria-checked', picked ? 'true' : 'false');

      const avatar = make('span', here ? 'avatar pick' : 'avatar pick away');
      fillAvatar(avatar, person.name);
      const main = make('span', 'pick-main');
      main.append(make('span', 'pick-name', person.name));
      main.append(make('span', here ? 'pick-status' : 'pick-status away',
        here ? 'Online now' : (person.offlineNote || 'Offline')));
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
    const button = $('create-group');
    button.textContent = count === 0 ? 'Pick at least one person' : 'Create group of ' + (count + 1);
    button.disabled = count === 0;
  }

  // Creating a group needs the server (FEATURES.groups); until then this only
  // runs in demo mode, where the group lives in memory.
  $('create-group').addEventListener('click', () => {
    const name = $('group-name').value.trim() || 'New group';
    const conversation = ChatStore.ensureConversation(name);
    conversation.group = true;
    conversation.members = [me].concat(Array.from(groupPicks));
    conversation.createdBy = me;
    openConversation(name, true);
  });

  // ---------- Me sheet ----------

  // Switching format closes the socket and reconnects with ?format=<new>.
  // Messages still waiting for an ack are resent in the new format.
  for (const button of $('me-format').querySelectorAll('button')) {
    button.addEventListener('click', () => {
      if (button.dataset.format === format) return;
      format = button.dataset.format;
      selectFormat($('me-format'), format);
      saveSession();
      if (!DEMO) Net.setProtocol(format);
      renderStatus();
    });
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
    composerText.placeholder = 'Message ' + shortName(key);
    showScreen('chat');
    renderMessages();
  }

  function renderChatHeader(conversation) {
    const group = conversation.group === true;
    const avatar = $('chat-avatar');
    avatar.className = 'avatar md' + (group ? ' group' : '');
    fillAvatar(avatar, conversation.key, conversation.createdBy);
    const online = !group && isOnline(conversation.key);
    if (FEATURES.presence && !group && !online) avatar.classList.add('away');
    if (online) avatar.append(make('span', 'presence'));

    $('chat-title').textContent = conversation.key;
    const sub = $('chat-sub');
    sub.replaceChildren();
    if (group) {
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

    for (const message of conversation.messages) {
      const day = Util.dayLabel(message.timestamp);
      if (day !== lastDay) {
        messageList.append(makeDayLabel(day, conversation, lastDay === null));
        lastDay = day;
        last = null;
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
      if (message.mine && message.waitingNote) {
        messageList.append(make('li', 'bubble-note', message.waitingNote));
      }
      if (message.mine && message.status !== 'failed') tipTarget = item;
      last = message;
    }

    const showTip = !group && tipTarget !== null && !tipSeen();
    messageList.classList.toggle('has-tip', showTip);
    if (showTip) addTip(tipTarget);
    if (keepPlace && !wasNearBottom) {
      messageList.scrollTop = oldTop;
    } else {
      scrollToBottom();
    }
  }

  // "Today" (or a date). In a group, the first day also says who made the group.
  function makeDayLabel(day, conversation, first) {
    if (!conversation.group || !first || !conversation.createdBy) {
      return make('li', 'day-pill', day);
    }
    const block = make('li', 'day-block');
    const creator = conversation.createdBy === me ? 'You' : conversation.createdBy;
    const added = conversation.members
      .filter((name) => name !== conversation.createdBy)
      .map((name) => (name === me ? 'you' : name));
    block.append(make('span', 'day-chip', day), make('br'),
      make('span', 'system-note', creator + ' created the group and added ' + Util.listNames(added)));
    return block;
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
      } else if (message.deliveredTo !== undefined) {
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
    const bubble = make('button', 'bubble mine' + (failed ? ' failed' : ''));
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
    return { type: 'send', id: message.id, from: me, to: message.to, timestamp: message.timestamp, text: message.text };
  }

  function encoded(message, fmt) {
    const protocol = fmt === 'pipe' ? window.PipeProtocol : window.JsonProtocol;
    return protocol.encode(frameOf(message));
  }

  function openTrip(id) {
    const message = ChatStore.findMessage(id);
    if (message === null) return;
    tripMessage = message;
    dismissTip();

    // The message, ringed, above the dimmed chat.
    const top = $('trip-bubble');
    const copy = make('div', 'bubble mine selected');
    fillBubble(copy, message, false);
    top.replaceChildren(copy);

    // The steps: what this phone measured, plus the server's times in full mode.
    const trip = FEATURES.tripDetails === 'full' ? message.trip : undefined;
    const steps = [{ title: 'Sent from your phone', time: Util.timeExact(message.sentAt || message.timestamp) }];
    const storedMs = trip ? trip.storedMs : (message.ackedAt ? message.ackedAt - message.sentAt : null);
    if (storedMs !== null) {
      steps.push({ title: 'Stored on the server', time: '+' + storedMs + ' ms', note: 'The server acked it, so your phone stopped resending.' });
    }
    if (trip) {
      steps.push({ title: 'Pushed to ' + message.to + '\'s phone', time: '+' + trip.pushedMs + ' ms', note: trip.pushedNote });
      steps.push({
        title: message.to + '\'s phone confirmed',
        time: '+' + trip.confirmedMs + ' ms',
        note: 'Delivered ' + (trip.pushedMs + trip.confirmedMs) + ' ms after the server stored it. This is when you see ✓✓.',
      });
    }
    renderSteps(steps);

    // "81 ms end to end. 139 bytes as JSON." (only the bytes without the server's times)
    const sentFormat = message.format || format;
    const summary = $('trip-summary');
    summary.replaceChildren();
    if (trip) {
      summary.append(make('strong', null, (trip.storedMs + trip.pushedMs + trip.confirmedMs) + ' ms'), ' end to end. ');
    }
    summary.append(make('strong', null, Util.byteLength(encoded(message, sentFormat)) + ' bytes'),
      ' as ' + FORMAT_NAMES[sentFormat] + '.');

    selectFormat($('wire-format'), sentFormat);
    renderWire(sentFormat);
    tripSheet.hidden = false;
  }

  function renderSteps(steps) {
    const box = $('trip-steps');
    box.replaceChildren();
    steps.forEach((step, index) => {
      const last = index === steps.length - 1;
      const row = make('div', last ? 'step last' : 'step');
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

  function sendText(to, text) {
    const now = Clock.now();
    if (DEMO) {
      // Demo mode has no server: the message is "stored" and delivered right away.
      const id = 'amr-demo-' + now + '-' + Math.random().toString(36).slice(2, 6);
      ChatStore.addOutgoing(id, to, text, now, format);
      ChatStore.updateStatus(id, 'delivered', null, { ackedAt: now + DEMO.rttMs });
    } else {
      const id = Net.send(to, text); // net.js queues it and resends every 5 s until the server acks
      ChatStore.addOutgoing(id, to, text, now, format);
    }
    if (openChat === to) {
      renderMessages();
    }
  }

  // A failed message is removed and sent again as a new message (new id),
  // because net.js gives every send a fresh id.
  function resend(message) {
    ChatStore.removeMessage(message.id);
    sendText(message.to, message.text);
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

  // ---------- Messages from the network ----------

  // net.js calls this for every ack, error and deliver it receives.
  function handleNetMessage(message) {
    if (message.type === 'deliver') {
      handleDeliver(message);
    } else if (message.type === 'ack') {
      handleAck(message);
    } else if (message.type === 'error') {
      handleError(message);
    }
  }

  function handleDeliver(message) {
    const isOpen = openChat === message.from && document.visibilityState === 'visible';
    if (!ChatStore.addIncoming(message, isOpen)) {
      return; // already have it (replayed after a reconnect)
    }
    if (openChat === message.from) {
      renderMessages(true); // keeps the user's place if they scrolled up to read older messages
    } else if (!screens.list.hidden) {
      renderList();
    }
  }

  // Server ack texts: "hello <name>" (answer to our hello), "delivered",
  // "queued" (recipient offline, stored for later), "duplicate" (the server
  // already had this id: our first ack was lost).
  function handleAck(ack) {
    const now = Date.now();
    if (typeof ack.text === 'string' && ack.text.startsWith('hello ')) {
      // hello was sent the moment the socket opened, so this is one round trip.
      if (onlineAt !== 0) rttMs = now - onlineAt;
      renderStatus();
      return;
    }
    const message = ChatStore.findMessage(ack.id);
    if (message === null || !message.mine) {
      return;
    }
    let status = message.status;
    if (ack.text === 'delivered') {
      status = 'delivered';
    } else if (ack.text === 'queued') {
      if (status !== 'delivered') status = 'sent';
    } else if (ack.text === 'duplicate') {
      if (status === 'sending') status = 'sent';
    }
    const extra = {};
    if (!message.ackedAt) {
      extra.ackedAt = now;
      // A first ack within the resend time is a fair round-trip measurement.
      if (now - message.sentAt < 5000) {
        rttMs = now - message.sentAt;
        if (!screens.list.hidden) renderStatus();
      }
    }
    if (status !== message.status || extra.ackedAt) {
      refreshBubble(ChatStore.updateStatus(ack.id, status, message.reason, extra));
    }
    if (!screens.list.hidden) renderList();
  }

  function handleError(error) {
    const message = error.id ? ChatStore.findMessage(error.id) : null;
    if (message !== null && message.mine && message.status !== 'delivered') {
      refreshBubble(ChatStore.updateStatus(error.id, 'failed', error.text));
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
    const session = loadSession();
    if (session && typeof session.username === 'string' && checkName(session.username) === null) {
      loginFormat = session.format === 'pipe' ? 'pipe' : 'json';
      startSession(session.username, loginFormat);
    } else {
      history.replaceState(null, '', location.pathname);
      showLogin();
    }
  }

  // Demo mode: opens the screen named in ?screen=..., filled like the design.
  function startDemo() {
    const screen = DEMO.screen;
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
      openConversation('Team 4 (CSEN503)', true);
    } else if (screen === 'newgroup') {
      openNewChat('group');
      $('group-name').value = DEMO.newGroup.name;
      groupPicks = new Set(DEMO.newGroup.picked);
      renderPeoplePick();
    }
  }
})();
