// dashboard.js
// The server dashboard (design/boards/Dashboard.dc.html): draws the page from
// one "stats" object.
//
// Where the stats come from:
//   /dashboard.html?demo=1   example figures from demo.js (the design's evening): the whole board
//   /dashboard.html          GET /stats every second (server/server.js). Today it sends five
//                            numbers and the phone list, drawn by renderLive():
//                              { onlineUsers, wsClients, heldPolls, totalMessages, messagesPerSecond,
//                                phones: [{ user, transport: "ws"|"poll", format, address, since }] }
//                            plus a messages-per-second chart of the last minute, made from
//                            this page's own readings. The rest waits for FEATURES.serverStats.
//
// The full stats object the rest of the board needs (all times are Date.now()
// milliseconds), like a Java record. render() draws it:
//   {
//     host: "192.168.1.8:3000",            address phones open
//     now: 1765309410000,                    the server's clock (for "4 s ago")
//     startedAt: ...,                        when the server started ("up 1 h 23 min")
//     phones: [{ user, address, format: "json"|"pipe", since, sent, got, heartbeatAt }],
//     minutesFrom: ...,                      start of the oldest minute in perMinute
//     perMinute: [[json, pipe], ...],        messages per minute, last 30, oldest first
//     delivery: { avgMs, p95Ms },            send -> recipient's ack, all messages
//     formats: { json: { avgBytes, avgMs }, pipe: { avgBytes, avgMs } },
//     waiting: [{ user, count, oldest }],    messages the server holds for offline users
//     events: [{ at, kind, ... }],           newest first; kind is one of
//        "delivered" { from, to, ms }   "queued" { from, to, waitingFor }
//        "duplicate" { from, id }       "online" / "offline" { user, format }
//   }

(function () {
  const POLL_MS = 1000;
  const LIVE_SECONDS = 60;     // the live chart shows the last minute
  const TRANSPORT_NAMES = { ws: 'WebSocket', poll: 'Long polling' };
  // The server pings every 5 s and closes a phone that missed one ping
  // (server/transport-ws.js), so no answer for over 10 s means it is about to go.
  const HEARTBEAT_LATE_MS = 10000;
  const FORMAT_NAMES = { json: 'JSON', pipe: 'Pipe' };

  const DEMO = window.Demo;
  const FEATURES = window.FEATURES;
  const make = Util.make;
  const $ = (id) => document.getElementById(id);

  // ---------- Small helpers ----------

  function plural(count, one, many) {
    return count + ' ' + (count === 1 ? one : many);
  }

  // "1 h 23 min", "5 min", "40 s"
  function duration(ms) {
    const minutes = Math.floor(ms / 60000);
    if (minutes < 1) return Math.max(0, Math.floor(ms / 1000)) + ' s';
    if (minutes < 60) return minutes + ' min';
    return Math.floor(minutes / 60) + ' h ' + (minutes % 60) + ' min';
  }

  // "21:43:07" for the event log.
  function clockTime(ts) {
    return Util.timeExact(ts).slice(0, 8);
  }

  // "Team 4 (CSEN503)" -> "Team 4", as in the event log of the design.
  function shortName(name) {
    return name.replace(/\s*\(.*\)\s*$/, '');
  }

  // "amr-1765309327410-13" -> "…-13"
  function shortId(id) {
    return id.replace(/^.+-(\d+)$/, '…-$1');
  }

  // Shows or hides every part that needs the server's figures.
  function applyFeatures() {
    for (const element of document.querySelectorAll('[data-feature]')) {
      element.toggleAttribute('hidden', !FEATURES[element.dataset.feature]);
    }
    // The live view's own parts: only without demo data and while the flag is off.
    const live = !DEMO && !FEATURES.serverStats;
    $('live-row').hidden = !live;
    $('demo-line').hidden = !live;
    $('live-nav').hidden = !live;
  }

  // ---------- Theme button ----------

  function renderThemeButton() {
    const dark = Theme.get() === 'dark';
    const label = dark ? 'Switch to light theme' : 'Switch to dark theme';
    const button = $('theme-button');
    button.setAttribute('aria-label', label);
    button.title = label;
    $('theme-word').textContent = dark ? 'Light theme' : 'Dark theme';
    button.querySelector('.icon-moon').toggleAttribute('hidden', dark);
    button.querySelector('.icon-sun').toggleAttribute('hidden', !dark);
  }

  $('theme-button').addEventListener('click', () => {
    Theme.toggle();
    renderThemeButton();
  });

  // ---------- Side menu ----------

  // The menu links jump to their section; the one tapped becomes the raised one.
  for (const link of document.querySelectorAll('.side-nav a')) {
    link.addEventListener('click', () => {
      for (const other of document.querySelectorAll('.side-nav a')) {
        other.classList.toggle('thumb', other === link);
        if (other === link) other.setAttribute('aria-current', 'page');
        else other.removeAttribute('aria-current');
      }
    });
  }

  // ---------- Header ----------

  // Opened on the laptop itself (localhost), the page does not know the address
  // phones should use; only the server does (stats.host), so the card waits for it.
  function isLoopback(hostname) {
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  }

  function renderHeader(stats) {
    const host = stats ? stats.host : location.host;
    $('open-address').textContent = 'http://' + host;
    document.querySelector('.open-card').hidden = !stats && isLoopback(location.hostname);
    $('listening').textContent = stats
      ? 'Listening on ' + host + ', up ' + duration(stats.now - stats.startedAt) + '. Updates every second.'
      : 'Listening on ' + host + '.';
  }

  function isLate(phone, now) {
    return now - phone.heartbeatAt > HEARTBEAT_LATE_MS;
  }

  function renderHeartbeat(stats) {
    const late = stats.phones.filter((phone) => isLate(phone, stats.now)).length;
    $('heartbeat-pill').classList.toggle('late', late > 0);
    $('heartbeat-word').textContent = late === 0
      ? 'All phones answering heartbeats'
      : plural(late, 'phone is', 'phones are') + ' not answering heartbeats';
  }

  // ---------- Key figures ----------

  function figure(number, text, extraClass) {
    const span = make('span', 'figure' + (extraClass ? ' ' + extraClass : ''));
    span.append(make('strong', null, String(number)), ' ' + text);
    return span;
  }

  function renderFigures(stats) {
    const box = $('figures');
    box.replaceChildren();
    const json = stats.phones.filter((p) => p.format === 'json').length;
    const pipe = stats.phones.length - json;
    box.append(figure(stats.phones.length, (stats.phones.length === 1 ? 'phone' : 'phones')
      + ' connected (' + json + ' JSON, ' + pipe + ' Pipe)'));

    const totals = stats.perMinute.map((m) => m[0] + m[1]);
    if (totals.length > 0) {
      const peak = Math.max(...totals);
      const peakAt = stats.minutesFrom + totals.indexOf(peak) * 60000;
      box.append(figure(totals[totals.length - 1], 'messages a minute (busiest ' + peak + ' at ' + Util.time(peakAt) + ')'));
    }
    box.append(figure(stats.delivery.avgMs + ' ms', 'average delivery time (slowest 5%: ' + stats.delivery.p95Ms + ' ms)'));
    for (const wait of stats.waiting) {
      box.append(figure(wait.count, (wait.count === 1 ? 'message' : 'messages') + ' waiting for ' + wait.user
        + ' (oldest ' + Util.time(wait.oldest) + ')', 'waiting'));
    }
  }

  // ---------- Chart ----------

  // The top of the chart: the busiest minute rounded up to an even number, so
  // the middle line is a whole number (64 -> 0 / 32 / 64).
  function chartMax(peak) {
    return Math.max(2, Math.ceil(peak / 2) * 2);
  }

  function renderChart(stats) {
    const minutes = stats.perMinute;
    const totals = minutes.map((m) => m[0] + m[1]);
    const peak = Math.max(0, ...totals);
    const max = chartMax(peak);
    const chart = $('bars').closest('.chart');
    chart.querySelector('.y-top').textContent = String(max);
    chart.querySelector('.y-mid').textContent = String(max / 2);

    const bars = $('bars');
    bars.replaceChildren();
    minutes.forEach(([json, pipe], index) => {
      const total = json + pipe;
      const at = stats.minutesFrom + index * 60000;
      const bar = make('div', 'bar');
      bar.title = Util.time(at) + ', ' + total + ' messages (' + json + ' JSON, ' + pipe + ' Pipe)';
      const stack = make('div', 'stack');
      stack.style.height = (total / max * 100).toFixed(3) + '%';
      const pipePart = make('div', 'pipe');
      pipePart.style.height = (total === 0 ? 0 : pipe / total * 100).toFixed(3) + '%';
      stack.append(pipePart, make('div', 'json'));
      bar.append(stack);
      bars.append(bar);
    });

    const label = $('peak-label');
    const peakIndex = totals.indexOf(peak);
    label.hidden = totals.length === 0;
    if (totals.length > 0) {
      label.textContent = peak + ' at ' + Util.time(stats.minutesFrom + peakIndex * 60000);
      label.style.left = ((peakIndex + 0.5) / totals.length * 100).toFixed(2) + '%';
    }

    // First, middle and last minute under the chart.
    const axis = $('x-axis');
    axis.replaceChildren();
    if (totals.length > 0) {
      for (const index of [0, Math.floor(totals.length / 2), totals.length - 1]) {
        axis.append(make('span', null, Util.time(stats.minutesFrom + index * 60000)));
      }
    }
  }

  // ---------- JSON vs Pipe ----------

  // One "JSON [=====] 139 B" row; the longer of the two fills the track.
  function meter(format, value, max, unit) {
    const row = make('div', 'meter');
    const track = make('span', 'meter-track');
    const fill = make('span', 'meter-fill ' + format);
    fill.style.width = (max === 0 ? 0 : value / max * 100).toFixed(1) + '%';
    track.append(fill);
    row.append(make('span', null, FORMAT_NAMES[format]), track, make('span', 'meter-value', value + ' ' + unit));
    return row;
  }

  function renderCompare(stats) {
    const json = stats.formats.json;
    const pipe = stats.formats.pipe;
    const sizeMax = Math.max(json.avgBytes, pipe.avgBytes);
    const timeMax = Math.max(json.avgMs, pipe.avgMs);
    $('size-bars').replaceChildren(meter('json', json.avgBytes, sizeMax, 'B'), meter('pipe', pipe.avgBytes, sizeMax, 'B'));
    $('time-bars').replaceChildren(meter('json', json.avgMs, timeMax, 'ms'), meter('pipe', pipe.avgMs, timeMax, 'ms'));
    // "Pipe 39% smaller" (or JSON, if that ever turns out smaller)
    const smaller = pipe.avgBytes <= json.avgBytes ? 'pipe' : 'json';
    const percent = sizeMax === 0 ? 0 : Math.round((1 - Math.min(json.avgBytes, pipe.avgBytes) / sizeMax) * 100);
    $('size-verdict').textContent = FORMAT_NAMES[smaller] + ' ' + percent + '% smaller';
  }

  // ---------- Connected phones ----------

  function renderPhones(stats) {
    const rows = $('phone-rows');
    rows.replaceChildren();
    for (const phone of stats.phones) {
      const row = make('tr');
      const user = make('th', null, phone.user);
      user.scope = 'row';
      const format = make('td');
      format.append(make('span', 'format-pill ' + phone.format, FORMAT_NAMES[phone.format]));
      const late = isLate(phone, stats.now);
      const seconds = Math.max(0, Math.round((stats.now - phone.heartbeatAt) / 1000));
      row.append(user,
        make('td', 'tabular', phone.address),
        format,
        make('td', 'tabular', Util.time(phone.since)),
        make('td', 'num', phone.sent + ' / ' + phone.got),
        make('td', 'num beat' + (late ? ' late' : ''), seconds + ' s ago'));
      rows.append(row);
    }
  }

  // ---------- Event log ----------

  // One line: "21:43:07 amr → yassin delivered 49 ms". Every part is text.
  function logLine(event) {
    const line = make('div');
    line.append(make('span', 'when', clockTime(event.at)), ' ');
    if (event.kind === 'delivered') {
      line.append(event.from + ' → ' + shortName(event.to) + ' ', make('span', 'ok', 'delivered'), ' ' + event.ms + ' ms');
    } else if (event.kind === 'queued') {
      line.append(event.from + ' → ' + shortName(event.to) + ' ', make('span', 'warn', 'queued'),
        event.waitingFor ? ' for ' + event.waitingFor : '');
    } else if (event.kind === 'duplicate') {
      line.append(event.from + ' id ' + shortId(event.id) + ' ', make('span', 'warn', 'duplicate, ignored'));
    } else if (event.kind === 'online' || event.kind === 'offline') {
      line.append(event.user + ' ', make('span', event.kind === 'online' ? 'ok' : 'warn', event.kind),
        event.format ? ' (' + FORMAT_NAMES[event.format] + ')' : '');
    } else {
      line.append(String(event.kind));
    }
    return line;
  }

  function renderLog(stats) {
    $('log-lines').replaceChildren(...stats.events.map(logLine));
  }

  // ---------- Live: the five numbers GET /stats sends today ----------

  // One figure per number. They do not add up: a phone on long polling stays
  // "online" for 30 s between polls, while "held open" counts only the polls
  // the server is holding right now.
  function renderLive(live) {
    $('listening').textContent = 'Listening on ' + location.host + '. Updates every second.';
    $('figures').replaceChildren(
      figure(live.onlineUsers, live.onlineUsers === 1 ? 'phone online' : 'phones online'),
      figure(live.wsClients, 'on WebSocket'),
      figure(live.heldPolls, live.heldPolls === 1 ? 'long poll held open' : 'long polls held open'),
      figure(live.messagesPerSecond, live.messagesPerSecond === 1 ? 'message a second' : 'messages a second'),
      figure(live.totalMessages, 'messages since the server started'));
    addReading(typeof live.messagesPerSecond === 'number' ? live.messagesPerSecond : null);
    renderLiveChart();
    renderLivePhones(live.phones);
  }

  // ---------- Live: messages per second, last minute ----------

  // One reading per second, oldest first; null when the server did not answer.
  // (Java: a fixed-size queue of Integer.)
  const readings = [];

  function addReading(value) {
    readings.push(value);
    if (readings.length > LIVE_SECONDS) readings.shift();
  }

  // One bar per second, the newest on the right. Empty seconds are gaps.
  function renderLiveChart() {
    const peak = Math.max(0, ...readings.filter((value) => value !== null));
    const max = chartMax(peak);
    const chart = $('live-bars').closest('.chart');
    chart.querySelector('.y-top').textContent = String(max);
    chart.querySelector('.y-mid').textContent = String(max / 2);
    const bars = $('live-bars');
    bars.replaceChildren();
    // Pad on the left so the chart always spans a whole minute.
    const padded = new Array(LIVE_SECONDS - readings.length).fill(null).concat(readings);
    padded.forEach((value, index) => {
      const bar = make('div', value === null ? 'bar empty' : 'bar');
      const stack = make('div', 'stack');
      stack.style.height = (value === null ? 0 : value / max * 100).toFixed(3) + '%';
      bar.append(stack);
      const ago = LIVE_SECONDS - 1 - index;
      bar.title = value === null ? ago + ' s ago, no reading' : ago + ' s ago, ' + plural(value, 'message', 'messages');
      bars.append(bar);
    });
    const latest = readings.length > 0 ? readings[readings.length - 1] : null;
    bars.setAttribute('aria-label', 'Messages per second, last minute. Busiest second: ' + peak
      + (latest !== null ? '. Now: ' + latest + '.' : '.'));
  }

  // ---------- Live: connected phones ----------

  // One row per logged-in connection; a user on two phones has two rows.
  function renderLivePhones(phones) {
    const rows = $('live-phone-rows');
    rows.replaceChildren();
    const list = (Array.isArray(phones) ? phones : []).slice().sort((a, b) => a.since - b.since);
    if (list.length === 0) {
      const row = make('tr', 'empty-row');
      row.setAttribute('role', 'row');
      const cell = make('td', null, 'No phones logged in right now.');
      cell.setAttribute('role', 'cell');
      cell.colSpan = 5;
      row.append(cell);
      rows.append(row);
      return;
    }
    for (const phone of list) {
      const row = make('tr');
      row.setAttribute('role', 'row');
      const user = make('th', null, phone.user);
      user.scope = 'row';
      user.setAttribute('role', 'rowheader');
      const format = make('td');
      const name = FORMAT_NAMES[phone.format] || String(phone.format);
      format.append(make('span', 'format-pill ' + (phone.format === 'pipe' ? 'pipe' : 'json'), name));
      row.append(user,
        make('td', 'tabular', phone.address || ''),
        make('td', null, TRANSPORT_NAMES[phone.transport] || String(phone.transport)),
        format,
        make('td', 'num', Util.time(phone.since)));
      for (const cell of row.querySelectorAll('td')) cell.setAttribute('role', 'cell');
      rows.append(row);
    }
  }

  // The server stopped answering: the last numbers stay, the line says so.
  function renderUnreachable() {
    $('listening').textContent = "Can't reach " + location.host + '. Trying again every second.';
    if (!DEMO && !FEATURES.serverStats) {
      addReading(null);
      renderLiveChart();
    }
  }

  // ---------- Everything ----------

  function render(stats) {
    renderHeader(stats);
    if (!stats) return;
    renderHeartbeat(stats);
    renderFigures(stats);
    renderChart(stats);
    renderCompare(stats);
    renderPhones(stats);
    renderLog(stats);
  }

  // Asks the server for fresh stats; a failed request keeps the last ones on screen.
  // With FEATURES.serverStats on, /stats has the full shape above.
  async function poll() {
    try {
      const response = await fetch('/stats', { cache: 'no-store' });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const stats = await response.json();
      if (FEATURES.serverStats) render(stats);
      else renderLive(stats);
    } catch (err) {
      renderUnreachable(); // server restarting: try again next second
    }
  }

  applyFeatures();
  renderThemeButton();
  if (DEMO) {
    render(DEMO.dashboard);
  } else {
    render(null);
    poll();
    setInterval(poll, POLL_MS);
  }
})();
