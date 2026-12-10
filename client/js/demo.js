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
  function theirs(from, to, time, text) {
    counter++;
    return { id: from + '-demo-' + counter, from: from, to: to, text: text, timestamp: time, mine: false };
  }
  function mine(to, time, text, status, extra) {
    counter++;
    const message = {
      id: 'amr-demo-' + counter, from: 'amr', to: to, text: text, timestamp: time,
      mine: true, status: status, format: 'json', sentAt: time,
    };
    return Object.assign(message, extra || {});
  }

  const sent = at(21, 43, 7, 120); // the message on the trip sheet

  window.FEATURES = { groups: true, accounts: true, presence: true, tripDetails: 'full', demo: true };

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
      'Team 4 (CSEN503)': {
        key: 'Team 4 (CSEN503)', group: true, unread: 1,
        members: ['amr', 'ali', 'yassin', 'sara'],
        createdBy: 'ali',
        messages: [
          theirs('ali', 'Team 4 (CSEN503)', at(21, 28), 'demo slot is Sunday 11:15, room C7.301. be there 10:45'),
          theirs('yassin', 'Team 4 (CSEN503)', at(21, 29), "who's bringing the laptop? the server has to run on it"),
          mine('Team 4 (CSEN503)', at(21, 30), "I'll bring mine, and a phone hotspot in case the uni Wi-Fi blocks us", 'delivered', {
            deliveredTo: 2,
            memberCount: 3,
            waitingNote: "sara is offline. She'll get it when her phone reconnects.",
          }),
          theirs('ali', 'Team 4 (CSEN503)', at(21, 30, 40), "perfect. I'll print the PDF"),
        ],
      },
      ali: {
        key: 'ali', unread: 0, messages: [
          mine('ali', at(20, 58), 'See you tomorrow', 'delivered'),
        ],
      },
      sara: {
        key: 'sara', unread: 0, messages: [
          mine('sara', at(19, 12), 'are you coming to the lab?', 'sent'), // only reached the server
        ],
      },
    },

    // The "New group" sheet as the design shows it.
    newGroup: { name: 'Networks study', picked: ['yassin', 'ali'] },
  };
})();
