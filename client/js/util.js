// util.js
// Small helpers shared by app.js. No screen logic here, a bit like a Java
// "Utils" class full of static methods.
//   Clock.now()               the current time (frozen in demo mode)
//   Util.time(ts)             "21:43"           (24-hour, any locale)
//   Util.timeExact(ts)        "21:43:07.120"
//   Util.dayLabel(ts)         "Today", "Yesterday" or "9 Dec 2025"
//   Util.make(tag, cls, txt)  creates an element with safe text
//   Util.avatarColor(name)    the CSS token for someone's pastel avatar
//   Util.nameColor(name)      the CSS token for a sender name in a group
//   Util.initials(name)       "Y" for yassin, "T4" for "Team 4 (CSEN503)"
//   Util.listNames(names)     "yassin, ali and nour"

(function () {
  // ---------- Clock ----------

  // Everything that needs "now" asks this function, so demo mode can freeze
  // time at 21:43:30 (the evening shown in the design).
  const Clock = {
    now() {
      return window.Demo ? window.Demo.now : Date.now();
    },
  };

  // ---------- Times (always 24-hour) ----------

  // Pads a number with zeros on the left: pad(7, 2) -> "07"
  // (Java: String.format("%02d", 7)).
  function pad(number, width) {
    return String(number).padStart(width, '0');
  }

  // "21:43". Built by hand from the hours and minutes, so the result is the
  // same on every phone, whatever its language settings.
  function time(timestamp) {
    const d = new Date(timestamp);
    return pad(d.getHours(), 2) + ':' + pad(d.getMinutes(), 2);
  }

  // "21:43:07.120", for the message trip timeline.
  function timeExact(timestamp) {
    const d = new Date(timestamp);
    return time(timestamp) + ':' + pad(d.getSeconds(), 2) + '.' + pad(d.getMilliseconds(), 3);
  }

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // The label above the first message of each day.
  function dayLabel(timestamp) {
    const day = new Date(timestamp).toDateString();
    const now = Clock.now();
    if (day === new Date(now).toDateString()) return 'Today';
    if (day === new Date(now - 86400000).toDateString()) return 'Yesterday';
    const d = new Date(timestamp);
    return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear();
  }

  // ---------- DOM ----------

  // Creates an element with a class and (optional) text. textContent is used,
  // never innerHTML, so a message like "<b>hi</b>" is shown as plain text.
  function make(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined && text !== null) element.textContent = text;
    return element;
  }

  // ---------- People ----------

  // The four people in the design have their own avatar colour token. Anyone
  // else gets one of the same four, picked from their name, so a name always
  // gets the same colour.
  const AVATAR_NAMES = ['yassin', 'ali', 'nour', 'omar'];

  // FNV-1a, 32-bit: mixes every character into the hash, so similar names
  // ("alice", "bob", "carol") spread over all four colours. (A plain
  // hash * 31 + char, like Java's String.hashCode(), sent most names to one colour.)
  function hashIndex(name, size) {
    let hash = 0x811c9dc5;                    // FNV offset basis
    for (const ch of name) {
      hash ^= ch.codePointAt(0);
      hash = Math.imul(hash, 0x01000193);     // FNV prime, multiplied as a 32-bit int
    }
    return (hash >>> 0) % size;               // >>> 0 reads it as unsigned
  }

  function avatarColor(name) {
    const key = AVATAR_NAMES.includes(name) ? name : AVATAR_NAMES[hashIndex(name, AVATAR_NAMES.length)];
    return 'var(--avatar-' + key + ')';
  }

  // Sender names in a group. Only ali and yassin have a name token in the
  // design; everyone else uses the secondary text colour.
  function nameColor(name) {
    return name === 'ali' || name === 'yassin' ? 'var(--name-' + name + ')' : 'var(--text-2)';
  }

  // First letter of a name, or of the first two words for a group:
  // "Team 4 (CSEN503)" -> "T4".
  function initials(name) {
    const words = name.replace(/\(.*\)/, '').trim().split(/\s+/);
    if (words.length > 1) {
      return (words[0].charAt(0) + words[1].charAt(0)).toUpperCase();
    }
    return name.charAt(0).toUpperCase();
  }

  // ["yassin", "ali", "nour"] -> "yassin, ali and nour"
  function listNames(names) {
    if (names.length <= 1) return names.join('');
    return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
  }

  // Byte length of a string as it goes over the network (UTF-8): Arabic
  // letters take 2 bytes each, so this is not the same as text.length.
  function byteLength(text) {
    return new TextEncoder().encode(text).length;
  }

  window.Clock = Clock;
  window.Util = { time, timeExact, dayLabel, make, avatarColor, nameColor, initials, listNames, byteLength };
})();
