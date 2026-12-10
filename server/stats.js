// stats.js
// Counts messages for the live statistics (GET /stats and the /dashboard page).
// - totalMessages: every new message the server accepted since it started.
// - messagesPerSecond: how many of them arrived during the last second.
// The number of connected clients is counted by the transports themselves.

const ONE_SECOND_MS = 1000;

let total = 0;

// The arrival times (ms) of the messages from the last second, oldest first.
// Counting the entries gives the messages per second. (Java: a Queue<Long>)
const recentTimes = [];

// Removes arrival times older than one second from the front of the list.
function dropOldTimes() {
  const cutoff = Date.now() - ONE_SECOND_MS;
  while (recentTimes.length > 0 && recentTimes[0] < cutoff) {
    recentTimes.shift(); // removes the first (oldest) entry
  }
}

// Called by core.js once for every new message.
function countMessage() {
  total = total + 1;
  recentTimes.push(Date.now());
  dropOldTimes(); // keeps the list small even if nobody reads the stats
}

function totalMessages() {
  return total;
}

function messagesPerSecond() {
  dropOldTimes();
  return recentTimes.length;
}

module.exports = { countMessage, totalMessages, messagesPerSecond };
