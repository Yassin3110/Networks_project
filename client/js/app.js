// app.js
// The Mobile UI: draws the three screens and connects them to the network
// layer (net.js -> window.Net) and the chat logs (store.js -> window.ChatStore).
//
// Flow of one message:
//   I type and tap Send -> Net.send(to, text) returns the message id
//     -> ChatStore.addOutgoing(...) saves it as "sending" -> bubble drawn with a clock
//   Server answers with an ack -> Net calls handleNetMessage(ack)
//     -> status becomes "sent" (queued) or "delivered" -> the bubble's ticks change
//   Someone messages me -> Net acks it to the server and calls handleNetMessage(deliver)
//     -> ChatStore.addIncoming(...) -> bubble drawn, or unread badge in the chat list
//
// Like Java Swing: we look up the elements once, attach listeners
// (similar to addActionListener), and re-draw parts of the page when data changes.

(function () {
  const SESSION_KEY = 'chat:session';            // remembers who is logged in on this phone
  const NAME_PATTERN = /^[A-Za-z0-9_.-]{1,20}$/;  // allowed usernames
  const TOAST_MS = 3500;

  // ---------- Elements (looked up once) ----------

  const $ = (id) => document.getElementById(id); // short helper, like a static method

  const screens = { login: $('login-screen'), list: $('list-screen'), chat: $('chat-screen') };
  const loginForm = $('login-form');
  const loginName = $('login-name');
  const loginError = $('login-error');
  const chatList = $('chat-list');
  const emptyList = $('empty-list');
  const menuPanel = $('menu-panel');
  const newChatSheet = $('new-chat-sheet');
  const newChatName = $('new-chat-name');
  const newChatError = $('new-chat-error');
  const chatTitle = $('chat-title');
  const messageList = $('message-list');
  const composer = $('composer');
  const composerText = $('composer-text');
  const toast = $('toast');

  // ---------- State ----------

  let me = null;            // my username once logged in
  let format = 'json';      // current wire format: "json" or "pipe"
  let connection = 'offline'; // last status from net.js: "connecting", "online", "offline"
  let openChat = null;      // username of the conversation on screen, or null
  let toastTimer = null;

  // ---------- Small helpers ----------

  function showScreen(name) {
    for (const key of Object.keys(screens)) {
      screens[key].hidden = key !== name;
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

  function selectedFormat(groupName) {
    const checked = document.querySelector('input[name="' + groupName + '"]:checked');
    return checked ? checked.value : 'json';
  }

  function setRadio(groupName, value) {
    for (const input of document.querySelectorAll('input[name="' + groupName + '"]')) {
      input.checked = input.value === value;
    }
  }

  function formatTime(timestamp) {
    return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function formatDay(timestamp) {
    const day = new Date(timestamp).toDateString();
    if (day === new Date().toDateString()) return 'Today';
    if (day === new Date(Date.now() - 86400000).toDateString()) return 'Yesterday';
    return new Date(timestamp).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
  }

  // Creates an element with a class and (optional) text. textContent is used,
  // never innerHTML, so a message like "<b>hi</b>" is shown as plain text.
  function make(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function saveSession() {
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

  // ---------- Connection status ----------

  const STATUS_TEXT = {
    connecting: 'Connecting...',
    online: 'Online',
    offline: 'Offline, retrying...',
  };

  function renderStatus() {
    let text = STATUS_TEXT[connection] || connection;
    if (connection === 'online') {
      text += ' · ' + format.toUpperCase(); // "Online · JSON"
    }
    for (const prefix of ['list', 'chat']) {
      $(prefix + '-status').textContent = text;
      $(prefix + '-dot').className = 'dot ' + connection;
    }
  }

  function handleNetStatus(status) {
    connection = status;
    renderStatus();
  }

  // ---------- Login / logout ----------

  function startSession(username, chosenFormat) {
    me = username;
    format = chosenFormat === 'pipe' ? 'pipe' : 'json';
    saveSession();
    ChatStore.load(me);
    $('menu-user').textContent = me;
    setRadio('menu-format', format);
    Net.onStatus(handleNetStatus);
    Net.onMessage(handleNetMessage);
    Net.connect(me, format); // net.js sends "hello"; the server then replays anything I missed

    // If the page was reloaded while a chat was open, reopen it, with the chat
    // list as the history entry underneath so Back still lands on the list.
    const state = history.state;
    if (state && state.chat) {
      history.replaceState(null, '', location.pathname);
      openConversation(state.chat, true);
    } else {
      showList();
    }
  }

  loginForm.addEventListener('submit', (event) => {
    event.preventDefault(); // stop the browser from reloading the page
    const name = loginName.value.trim();
    const problem = checkName(name);
    showError(loginError, problem);
    if (problem === null) {
      startSession(name, selectedFormat('login-format'));
    }
  });

  // net.js has no "disconnect", so logging out forgets the session and reloads
  // the page. The saved chats stay on the phone for the next login.
  $('logout-button').addEventListener('click', () => {
    try { localStorage.removeItem(SESSION_KEY); } catch (err) { /* ignore */ }
    history.replaceState(null, '', location.pathname);
    location.reload();
  });

  // ---------- Settings menu ----------

  $('menu-button').addEventListener('click', () => {
    menuPanel.hidden = !menuPanel.hidden;
  });

  // Switching format closes the socket and reconnects with ?format=<new>.
  // Messages still waiting for an ack are resent in the new format.
  for (const input of document.querySelectorAll('input[name="menu-format"]')) {
    input.addEventListener('change', () => {
      format = input.value;
      saveSession();
      Net.setProtocol(format);
      renderStatus();
    });
  }

  // ---------- Chat list ----------

  function showList() {
    openChat = null;
    showScreen('list');
    renderList();
  }

  function renderList() {
    chatList.replaceChildren(); // remove the old rows
    const conversations = ChatStore.listConversations();
    emptyList.hidden = conversations.length !== 0;
    let totalUnread = 0;

    for (const conversation of conversations) {
      const row = make('li', 'chat-row');
      row.append(make('div', 'avatar', conversation.key.charAt(0).toUpperCase()));

      const middle = make('div', 'chat-row-main');
      middle.append(make('div', 'chat-row-name', conversation.key));
      const last = conversation.messages[conversation.messages.length - 1];
      const preview = last ? (last.mine ? 'You: ' : '') + last.text : 'No messages yet';
      const previewLine = make('div', 'chat-row-preview', preview);
      previewLine.dir = 'auto';
      middle.append(previewLine);
      row.append(middle);

      const side = make('div', 'chat-row-side');
      side.append(make('div', 'chat-row-time', last ? formatTime(last.timestamp) : ''));
      if (conversation.unread > 0) {
        side.append(make('span', 'badge', String(conversation.unread)));
        totalUnread += conversation.unread;
      }
      row.append(side);

      row.addEventListener('click', () => openConversation(conversation.key, true));
      chatList.append(row);
    }
    document.title = (totalUnread > 0 ? '(' + totalUnread + ') ' : '') + 'CSEN503 Chat';
  }

  // ---------- New chat sheet ----------

  $('new-chat-button').addEventListener('click', () => {
    newChatName.value = '';
    showError(newChatError, null);
    newChatSheet.hidden = false;
    newChatName.focus();
  });

  $('new-chat-cancel').addEventListener('click', () => { newChatSheet.hidden = true; });

  $('new-chat-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const name = newChatName.value.trim();
    let problem = checkName(name);
    if (problem === null && name === me) {
      problem = 'That is you';
    }
    showError(newChatError, problem);
    if (problem === null) {
      newChatSheet.hidden = true;
      ChatStore.ensureConversation(name);
      openConversation(name, true);
    }
  });

  // ---------- One conversation ----------

  // addToHistory = true pushes a browser history entry, so the phone's
  // Back button returns to the chat list instead of leaving the app.
  function openConversation(key, addToHistory) {
    openChat = key;
    if (addToHistory) {
      history.pushState({ chat: key }, '');
    }
    ChatStore.ensureConversation(key);
    ChatStore.markRead(key);
    chatTitle.textContent = key;
    menuPanel.hidden = true;
    showScreen('chat');
    renderMessages();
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

  function renderMessages() {
    messageList.replaceChildren();
    let lastDay = null;
    for (const message of ChatStore.getMessages(openChat)) {
      const day = formatDay(message.timestamp);
      if (day !== lastDay) {
        messageList.append(make('li', 'day-divider', day));
        lastDay = day;
      }
      messageList.append(makeBubble(message));
    }
    scrollToBottom();
  }

  // Builds one message bubble:
  //   <li class="bubble mine" data-id="..."><div class="text">..</div><div class="meta">12:30 ✓✓</div></li>
  function makeBubble(message) {
    const bubble = make('li', 'bubble ' + (message.mine ? 'mine' : 'theirs'));
    bubble.dataset.id = message.id;
    const text = make('div', 'text', message.text);
    text.dir = 'auto'; // Arabic text flows right-to-left, English left-to-right
    bubble.append(text);
    const meta = make('div', 'meta');
    fillMeta(meta, message);
    bubble.append(meta);
    if (message.mine && message.status === 'failed') {
      bubble.classList.add('failed');
      bubble.addEventListener('click', () => resend(message));
    }
    return bubble;
  }

  const TICKS = { sending: '◷', sent: '✓', delivered: '✓✓', failed: '!' };
  const TICK_TITLES = {
    sending: 'Sending: waiting for the server',
    sent: 'Stored on the server: recipient is offline',
    delivered: 'Delivered to the recipient\'s phone',
    failed: 'Failed',
  };

  function fillMeta(meta, message) {
    meta.replaceChildren(make('span', 'time', formatTime(message.timestamp)));
    if (message.mine) {
      const tick = make('span', 'tick ' + message.status, TICKS[message.status]);
      tick.title = message.reason || TICK_TITLES[message.status];
      meta.append(tick);
      if (message.status === 'failed') {
        meta.append(make('span', 'reason', message.reason || 'Tap to resend'));
      }
    }
  }

  // Re-draws one bubble after its status changed (cheaper than re-drawing all).
  function refreshBubble(message) {
    const old = messageList.querySelector('[data-id="' + CSS.escape(message.id) + '"]');
    if (old !== null) {
      old.replaceWith(makeBubble(message));
    }
  }

  function scrollToBottom() {
    messageList.scrollTop = messageList.scrollHeight;
  }

  function isNearBottom() {
    return messageList.scrollHeight - messageList.scrollTop - messageList.clientHeight < 80;
  }

  // ---------- Sending ----------

  function sendText(to, text) {
    const id = Net.send(to, text); // net.js queues it and resends every 5 s until the server acks
    ChatStore.addOutgoing(id, to, text, Date.now());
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
    composerText.style.height = composerText.scrollHeight + 'px';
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
    const wasNearBottom = isNearBottom();
    if (!ChatStore.addIncoming(message, isOpen)) {
      return; // already have it (replayed after a reconnect)
    }
    if (openChat === message.from) {
      renderMessages();
      if (!wasNearBottom) {
        // keep the user's place if they scrolled up to read older messages
        messageList.scrollTop = messageList.scrollHeight - messageList.clientHeight - 80;
      }
    } else if (!screens.list.hidden) {
      renderList();
    }
  }

  // Server ack texts: "delivered", "queued" (recipient offline, stored for later),
  // "duplicate" (the server already had this id: our first ack was lost).
  function handleAck(ack) {
    const message = ChatStore.findMessage(ack.id);
    if (message === null || !message.mine) {
      return; // e.g. the ack of our "hello"
    }
    let status = message.status;
    if (ack.text === 'delivered') {
      status = 'delivered';
    } else if (ack.text === 'queued') {
      if (status !== 'delivered') status = 'sent';
    } else if (ack.text === 'duplicate') {
      if (status === 'sending') status = 'sent';
    }
    if (status !== message.status) {
      refreshBubble(ChatStore.updateStatus(ack.id, status, null));
    }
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

  const session = loadSession();
  if (session && typeof session.username === 'string' && checkName(session.username) === null) {
    setRadio('login-format', session.format);
    startSession(session.username, session.format);
  } else {
    history.replaceState(null, '', location.pathname);
    showScreen('login');
  }
})();
