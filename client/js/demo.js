// demo.js
// Demo mode: open /?demo=1 to see the app filled with the exact data of the
// design (design/boards/*.dc.html): one evening, "now" frozen at 21:43:30 Cairo time.
// The data goes through the same render functions as live chats, so a demo
// screenshot can be compared pixel by pixel with design/screens/.
//
// Demo mode never connects to the server and never saves anything on the phone,
// so opening it cannot mix demo chats into someone's real ones.
//
// Extra parameter to open a given screen directly:
//   /?demo=1&screen=login | chats | chat | trip | group | newgroup
// or one of the 12 real-world states (design/boards/States.dc.html):
//   offline | reconnecting | caughtup | unreachable | waiting | notsent |
//   twice | switched | empty | loading | taken | banner
//
// Without ?demo=1 this file only sets window.Demo = null.

(function () {
  const params = new URLSearchParams(location.search);
  if (params.get('demo') !== '1') {
    window.Demo = null;
    return;
  }

  // Cairo is UTC+2 in December, so 21:43 in Cairo is 19:43 UTC on 9 Dec 2025.
  // at(21, 43, 7, 120) -> the timestamp of 21:43:07.120 that evening.
  function at(hours, minutes, seconds, ms) {
    return Date.UTC(2025, 11, 9, hours - 2, minutes, seconds || 0, ms || 0);
  }

  // Shortcuts to build messages, like small factory methods in Java.
  let counter = 0;
  // "to" is a username, or "group:<name>" for a group message (which then has "group" instead).
  function addressed(message, to) {
    if (to.startsWith('group:')) message.group = to.slice(6);
    else message.to = to;
    return message;
  }
  function theirs(from, to, time, text) {
    counter++;
    return addressed({ id: from + '-demo-' + counter, from: from, text: text, timestamp: time, mine: false }, to);
  }
  function mine(to, time, text, status, extra) {
    counter++;
    const message = addressed({
      id: 'amr-demo-' + counter, from: 'amr', text: text, timestamp: time,
      mine: true, status: status, format: 'json', sentAt: time,
    }, to);
    return Object.assign(message, extra || {});
  }

  const sent = at(21, 43, 7, 120); // the message on the trip sheet

  window.FEATURES = { groups: true, accounts: true, presence: true, tripDetails: 'full', serverStats: true, demo: true };

  window.Demo = {
    now: at(21, 43, 30),
    me: 'amr',
    format: 'json',
    host: '192.168.1.8:3000',
    rttMs: 38,
    screen: params.get('screen') || 'login',
    loginAt: at(20, 31), // when amr logged in: the login screen shows who was here then

    // Who is on the network, and since when (docs/ui-build-plan.md, section 5).
    people: [
      { name: 'yassin', ip: '.31', format: 'pipe', since: at(20, 24) },
      { name: 'ali', ip: '.27', format: 'json', since: at(20, 26) },
      { name: 'nour', ip: '.44', format: 'json', since: at(20, 27) },
      { name: 'amr', ip: '.23', format: 'json', since: at(20, 31) },
      { name: 'omar', ip: '.40', format: 'json', since: at(21, 38) },
      // offline; the note is the design's wording (the app cannot know anyone's pronoun)
      { name: 'sara', ip: '', format: '', since: null, offlineNote: "Offline. She'll get messages when she's back." },
    ],

    conversations: {
      yassin: {
        key: 'yassin', unread: 0, messages: [
          theirs('yassin', 'amr', at(21, 36), 'did you test the pipe format with weird characters?'),
          mine('yassin', at(21, 37), 'yes, sent `tea | coffee \\ C:\\new` and it came back identical', 'delivered'),
          mine('yassin', at(21, 37, 20), 'Arabic too: مرحبا يا ياسين', 'delivered'),
          theirs('yassin', 'amr', at(21, 42), 'nice. pushed the pipe codec, pull before 10'),
          theirs('yassin', 'amr', at(21, 42, 30), 'and check the reconnect, I killed the server twice'),
          mine('yassin', sent, 'On it. Testing offline replay now', 'delivered', {
            id: 'amr-1765309387120-14',
            ackedAt: sent + 32,
            // What the server will report once it sends its own times (plan, section 4).
            trip: {
              storedMs: 32,
              pushedMs: 6,
              confirmedMs: 43,
              pushedNote: 'yassin uses Pipe. The server re-encoded it for him.',
            },
          }),
        ],
      },
      'group:Team 4 (CSEN503)': {
        key: 'group:Team 4 (CSEN503)', group: true, unread: 1,
        members: ['amr', 'ali', 'yassin', 'sara'],
        createdBy: 'ali',
        messages: [
          theirs('ali', 'group:Team 4 (CSEN503)', at(21, 28), 'demo slot is Sunday 11:15, room C7.301. be there 10:45'),
          theirs('yassin', 'group:Team 4 (CSEN503)', at(21, 29), "who's bringing the laptop? the server has to run on it"),
          mine('group:Team 4 (CSEN503)', at(21, 30), "I'll bring mine, and a phone hotspot in case the uni Wi-Fi blocks us", 'delivered', {
            deliveredTo: 2,
            memberCount: 3,
            waitingNote: "sara is offline. She'll get it when her phone reconnects.",
          }),
          theirs('ali', 'group:Team 4 (CSEN503)', at(21, 30, 40), "perfect. I'll print the PDF"),
        ],
      },
      ali: {
        key: 'ali', unread: 0, messages: [
          mine('ali', at(20, 58), 'See you tomorrow', 'delivered'),
        ],
      },
      sara: {
        key: 'sara', unread: 0, messages: [
          // only reached the server; the note is the design's wording (it knows sara's pronoun)
          mine('sara', at(19, 12), 'are you coming to the lab?', 'sent', {
            queued: true,
            waitingNote: 'sara is offline. The server keeps this until her phone connects again.',
          }),
        ],
      },
    },

    // The "New group" sheet as the design shows it.
    newGroup: { name: 'Networks study', picked: ['yassin', 'ali'] },

    // The server dashboard (/dashboard.html?demo=1), in the shape GET /stats will
    // have (see js/dashboard.js), with the numbers of design/boards/Dashboard.dc.html.
    dashboard: {
      host: '192.168.1.8:3000',
      now: at(21, 43, 30),
      startedAt: at(20, 20, 30), // up 1 h 23 min
      phones: [
        { user: 'yassin', address: '192.168.1.31', format: 'pipe', since: at(20, 24), sent: 64, got: 57, heartbeatAt: at(21, 43, 26) },
        { user: 'ali', address: '192.168.1.27', format: 'json', since: at(20, 26), sent: 31, got: 40, heartbeatAt: at(21, 43, 29) },
        { user: 'nour', address: '192.168.1.44', format: 'json', since: at(20, 27), sent: 22, got: 26, heartbeatAt: at(21, 43, 27) },
        { user: 'amr', address: '192.168.1.23', format: 'json', since: at(20, 31), sent: 48, got: 52, heartbeatAt: at(21, 43, 28) },
        { user: 'omar', address: '192.168.1.40', format: 'json', since: at(21, 38), sent: 3, got: 9, heartbeatAt: at(21, 43, 23) },
      ],
      // Messages per minute, oldest first: [JSON, Pipe] for 21:13 ... 21:42.
      minutesFrom: at(21, 13),
      perMinute: [[18, 6], [22, 5], [20, 8], [25, 7], [30, 9], [28, 11], [33, 10], [36, 12], [40, 14], [48, 16],
        [48, 13], [46, 15], [44, 17], [42, 14], [38, 12], [35, 10], [30, 9], [29, 8], [27, 7], [31, 9],
        [33, 11], [30, 10], [28, 9], [26, 8], [29, 10], [31, 9], [28, 8], [27, 9], [29, 10], [28, 10]],
      delivery: { avgMs: 41, p95Ms: 96 },
      formats: { json: { avgBytes: 139, avgMs: 42 }, pipe: { avgBytes: 85, avgMs: 39 } },
      waiting: [{ user: 'sara', count: 5, oldest: at(19, 12) }],
      events: [ // newest first
        { at: at(21, 43, 7), kind: 'delivered', from: 'amr', to: 'yassin', ms: 49 },
        { at: at(21, 42, 51), kind: 'delivered', from: 'yassin', to: 'amr', ms: 38 },
        { at: at(21, 42, 12), kind: 'duplicate', from: 'amr', id: 'amr-1765309327410-13' },
        { at: at(21, 42, 7), kind: 'delivered', from: 'amr', to: 'nour', ms: 46 },
        { at: at(21, 38, 2), kind: 'online', user: 'omar', format: 'json' },
        { at: at(21, 30, 41), kind: 'queued', from: 'ali', to: 'Team 4 (CSEN503)', waitingFor: 'sara' },
        { at: at(21, 30, 12), kind: 'queued', from: 'amr', to: 'Team 4 (CSEN503)', waitingFor: 'sara' },
      ],
    },

    // The real-world states, with the words and times of design/boards/States.dc.html.
    // Each one opens a screen and says what the network did; app.js startDemo() reads it.
    states: {
      offline: {
        chat: 'nour', net: { phoneOffline: true },
        conversations: { nour: { key: 'nour', unread: 0, messages: [
          mine('nour', at(20, 5), 'leaving now', 'sending'),
          mine('nour', at(20, 5, 10), 'save me a seat', 'sending'),
        ] } },
      },
      reconnecting: { chat: 'yassin', net: { attempt: 3, retryInMs: 4000 } },
      caughtup: {
        chat: 'yassin', caughtUpSince: at(20, 12),
        conversations: { yassin: { key: 'yassin', unread: 0, messages: [
          theirs('yassin', 'amr', at(20, 14), 'did the replay work?'),
          theirs('yassin', 'amr', at(20, 15), 'no refresh needed?'),
        ] } },
      },
      unreachable: { login: true },
      waiting: { chat: 'sara' },
      notsent: {
        chat: 'omarr',
        conversations: { omarr: { key: 'omarr', unread: 0, messages: [
          // "Did you mean omar?" needs the list of who joined (presence), so it is demo data for now.
          mine('omarr', at(21, 39), 'hey omarr', 'failed', { reason: 'Nobody called "omarr" has joined.', suggest: 'omar' }),
        ] } },
      },
      twice: {
        chat: 'yassin', trip: 'amr-1765309327410-13',
        add: { yassin: mine('yassin', at(21, 42, 7, 410), 'pulling now', 'sent', {
          id: 'amr-1765309327410-13',
          duplicateAt: at(21, 42, 12, 437),
          trip: { duplicate: {
            storedAt: at(21, 42, 7, 441), cause: 'Wi-Fi dropped',
            resentAt: at(21, 42, 12, 410), duplicateAt: at(21, 42, 12, 437),
          } },
        }) },
      },
      switched: { format: 'pipe', switched: { format: 'pipe', waiting: 1 } },
      empty: { conversations: {} },
      loading: { conversations: {}, loading: true },
      taken: { login: true, taken: { name: 'amr', suggestions: ['amr2', 'amr.k'] } },
      banner: {
        chat: 'group:Team 4 (CSEN503)',
        banner: { from: 'yassin', text: 'pull before 10, I changed core.js' },
      },
    },
  };
})();
