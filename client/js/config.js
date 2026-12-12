// config.js
// Feature flags: parts of the design that need server work that is not done yet
// (see docs/ui-build-plan.md, section 4). While a flag is false, that part of the
// screen stays hidden; we never show it with made-up data.
//
// Like a Java class with public static final booleans, except that demo.js may
// switch them all on for /?demo=1, so the screens can be compared with the design.
//
//   groups       group chats and "New group"          (on: core.js routes groups and create-group)
//   accounts     password, Create account             (on: register and hello with a password)
//   presence     who is online right now              (on: read from GET /stats "phones" every 5 s)
//   tripDetails  "basic": only what this phone measures (sent, server ack)
//                "full":  every step, with the server's own times
//   serverStats  the dashboard parts GET /stats does not send yet: uptime, heartbeats,
//                per-minute chart, JSON vs Pipe, sent/got per phone, delivery times,
//                waiting messages, event log (the missing fields are listed in js/dashboard.js).
//                The live view already shows what /stats does send: the five numbers,
//                a per-second chart and the phone list (transport, format, address, since).

window.FEATURES = {
  groups: true,
  accounts: true,
  presence: true,
  tripDetails: 'basic',
  serverStats: false,
  demo: false, // true only in demo mode; shows controls that do nothing yet
};
