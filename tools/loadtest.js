// tools/loadtest.js
// Load test for the messaging server. Run it while the server is running:
//
//   node tools/loadtest.js --mode ws|poll --clients 10 --messages 50
//
// Optional: --size 32 (characters of text in each message)
//           --interval 50 (ms between two messages of one client; 0 = as fast as possible)
//           --host localhost:3000 (use the laptop's IP to test over Wi-Fi)
//
// It opens N fake clients (WebSocket or HTTP long polling). Client i sends
// --messages messages to client i+1 (the last one sends to the first, like a
// ring). For every message we measure the time from "sent" to "delivered to
// the recipient", then print average, minimum, maximum and 95th percentile.
// Results are written to tools/results/: one CSV with every message, and one
// line added to summary.csv per run (handy for charts).
//
// All clients live in this one program, so sender and receiver use the same
// clock and the measured times are exact.
//
// The server only accepts registered users, so each fake client first creates
// an account (POST /send, type "register") and then logs in with its password.

const fs = require('fs');
const path = require('path');
const WebSocket = require('ws');

const RESULTS_DIR = path.join(__dirname, 'results');
const WAIT_AFTER_SENDING_MS = 10000; // how long to wait for late deliveries
const PASSWORD = 'loadtest123';      // every fake client uses this password

// ---------- Options ----------

// Reads "--name value" pairs from the command line, with defaults.
function readOptions() {
  const options = { mode: 'ws', clients: 10, messages: 50, size: 32, interval: 50, host: 'localhost:3000' };
  const args = process.argv.slice(2); // the first two are "node" and the script path
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i].replace('--', '');
    if (!(name in options)) {
      throw new Error('Unknown option: ' + args[i]);
    }
    options[name] = typeof options[name] === 'number' ? Number(args[i + 1]) : args[i + 1];
  }
  if (options.mode !== 'ws' && options.mode !== 'poll') {
    throw new Error('--mode must be ws or poll');
  }
  return options;
}

const options = readOptions();
const runId = 'lt' + Date.now().toString(36); // unique per run, so names never clash
const expected = options.clients * options.messages;

// message id -> { from, to, sentAt, received }   (one entry per message sent)
const sent = new Map();
// one entry per delivered message: { id, from, to, sentAt, latencyMs }
const results = [];
let errors = 0;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Called when a "deliver" reaches a fake client. Records the latency once per message.
function recordDelivery(message) {
  const entry = sent.get(message.id);
  if (entry === undefined || entry.received) {
    return; // not one of ours, or delivered twice (we count it once)
  }
  entry.received = true;
  const latencyMs = performance.now() - entry.sentAt;
  results.push({ id: message.id, from: entry.from, to: entry.to, sentAt: entry.sentAt, latencyMs: latencyMs });
}

// ---------- Accounts ----------

// Sends one JSON message with POST /send and returns the server's reply.
// "query" is added to the URL (used for the login token).
async function postMessage(message, query) {
  const url = 'http://' + options.host + '/send' + (query || '');
  const response = await fetch(url, { method: 'POST', body: JSON.stringify(message) });
  return response.json();
}

// Creates the account of one fake client. Throws if the server refuses.
async function registerAccount(name) {
  const reply = await postMessage({ type: 'register', id: name + '-reg', from: name, text: PASSWORD });
  if (reply.type !== 'ack') {
    throw new Error('could not register ' + name + ': ' + reply.text);
  }
}

// ---------- WebSocket client ----------

// Connects, says hello, and resolves once the server acked the hello.
// Returns an object with send(message) and close().
function connectWs(name) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket('ws://' + options.host + '/?format=json');
    const client = {
      send: (message) => socket.send(JSON.stringify(message)),
      close: () => socket.close(),
    };
    socket.on('error', reject);
    socket.on('open', () => socket.send(JSON.stringify({ type: 'hello', from: name, text: PASSWORD })));
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString());
      if (message.type === 'ack' && message.text === 'hello ' + name) {
        resolve(client);
      } else if (message.type === 'deliver') {
        recordDelivery(message);
        // Confirm receipt, like a real phone, so the server marks it delivered.
        client.send({ type: 'ack', id: message.id, from: name, timestamp: Date.now() });
      } else if (message.type === 'error') {
        errors = errors + 1;
      }
    });
  });
}

// ---------- HTTP long polling client ----------

// Starts a poll loop for this user and returns an object with send(message) and close().
// Logs in first to get a token, which every poll and send must carry.
async function connectPoll(name) {
  const base = 'http://' + options.host;
  let running = true;
  let lastId = '';
  const login = await postMessage({ type: 'hello', id: name + '-login', from: name, text: PASSWORD });
  if (login.type !== 'ack') {
    throw new Error('could not log in ' + name + ': ' + login.text);
  }
  const tokenQuery = '?token=' + encodeURIComponent(login.token);

  // Asks for new messages forever; each request may be held up to 25 seconds.
  async function pollLoop() {
    while (running) {
      try {
        const url = base + '/poll?user=' + encodeURIComponent(name) + '&after=' + encodeURIComponent(lastId) +
          '&token=' + encodeURIComponent(login.token);
        const messages = await (await fetch(url)).json();
        for (const message of messages) {
          recordDelivery(message);
          lastId = message.id; // the next poll confirms everything up to here
        }
      } catch (err) {
        await sleep(500); // server busy or restarting: try again shortly
      }
    }
  }
  pollLoop();

  return {
    send: async (message) => {
      const reply = await postMessage(message, tokenQuery);
      if (reply.type === 'error') {
        errors = errors + 1;
      }
    },
    close: () => { running = false; },
  };
}

// ---------- Running the test ----------

// Builds a message text of exactly --size characters: "msg 7 " padded with "x".
function makeText(k) {
  return ('msg ' + k + ' ').padEnd(options.size, 'x').slice(0, options.size);
}

// One client sends all its messages to one recipient, waiting --interval ms between them.
async function sendAll(client, from, to) {
  for (let k = 0; k < options.messages; k++) {
    const message = { type: 'send', id: from + '-' + k, from: from, to: to, text: makeText(k), timestamp: Date.now() };
    sent.set(message.id, { from: from, to: to, sentAt: performance.now(), received: false });
    client.send(message);
    await sleep(options.interval);
  }
}

// Waits until every message is delivered, or until the time limit.
async function waitForDeliveries() {
  const deadline = Date.now() + WAIT_AFTER_SENDING_MS;
  while (results.length < expected && Date.now() < deadline) {
    await sleep(50);
  }
}

// ---------- Results ----------

// Returns the value below which `percent` % of the sorted values fall.
function percentile(sortedValues, percent) {
  const index = Math.ceil((percent / 100) * sortedValues.length) - 1;
  return sortedValues[Math.max(index, 0)];
}

function summarize(durationMs) {
  const latencies = results.map((r) => r.latencyMs).sort((a, b) => a - b); // ascending
  const total = latencies.reduce((sum, value) => sum + value, 0);
  return {
    delivered: results.length,
    lost: expected - results.length,
    avg: latencies.length > 0 ? total / latencies.length : 0,
    min: latencies.length > 0 ? latencies[0] : 0,
    max: latencies.length > 0 ? latencies[latencies.length - 1] : 0,
    p95: latencies.length > 0 ? percentile(latencies, 95) : 0,
    throughput: results.length / (durationMs / 1000), // delivered messages per second
  };
}

function printSummary(summary, csvFile) {
  const ms = (value) => value.toFixed(2) + ' ms';
  console.log('Mode: ' + options.mode + ' | clients: ' + options.clients + ' | messages per client: ' + options.messages +
    ' | size: ' + options.size + ' chars | interval: ' + options.interval + ' ms');
  console.log('Sent: ' + expected + ' | delivered: ' + summary.delivered + ' | lost: ' + summary.lost + ' | errors: ' + errors);
  console.log('Latency  avg ' + ms(summary.avg) + ' | min ' + ms(summary.min) + ' | max ' + ms(summary.max) + ' | p95 ' + ms(summary.p95));
  console.log('Throughput: ' + summary.throughput.toFixed(1) + ' messages/s');
  console.log('Raw results: ' + csvFile);
}

// Writes one CSV row per delivered message, and adds one row to summary.csv.
function writeCsv(summary) {
  fs.mkdirSync(RESULTS_DIR, { recursive: true }); // create the folder if missing
  const name = 'loadtest-' + options.mode + '-' + options.clients + 'c-' + options.messages + 'm-' +
    options.size + 's-' + options.interval + 'i-' + runId + '.csv';
  const lines = ['mode,clients,messageId,from,to,sentAtMs,latencyMs'];
  for (const r of results) {
    lines.push([options.mode, options.clients, r.id, r.from, r.to, r.sentAt.toFixed(2), r.latencyMs.toFixed(3)].join(','));
  }
  const csvFile = path.join(RESULTS_DIR, name);
  fs.writeFileSync(csvFile, lines.join('\n') + '\n');

  const summaryFile = path.join(RESULTS_DIR, 'summary.csv');
  if (!fs.existsSync(summaryFile)) {
    fs.writeFileSync(summaryFile, 'mode,clients,messagesPerClient,sizeChars,intervalMs,host,sent,delivered,lost,errors,avgMs,minMs,maxMs,p95Ms,throughputPerSec\n');
  }
  const row = [options.mode, options.clients, options.messages, options.size, options.interval, options.host,
    expected, summary.delivered, summary.lost, errors,
    summary.avg.toFixed(3), summary.min.toFixed(3), summary.max.toFixed(3), summary.p95.toFixed(3), summary.throughput.toFixed(1)];
  fs.appendFileSync(summaryFile, row.join(',') + '\n');
  return csvFile;
}

async function main() {
  const names = [];
  for (let i = 0; i < options.clients; i++) {
    names.push(runId + '-c' + i);
  }
  for (const name of names) {
    await registerAccount(name); // one at a time: password hashing is slow on purpose
  }
  const connect = options.mode === 'ws' ? connectWs : connectPoll;
  const clients = await Promise.all(names.map((name) => connect(name)));
  await sleep(500); // let every client finish connecting (polls get held open)

  const start = performance.now();
  // Client i sends to client i+1; "%" wraps the last one around to client 0.
  await Promise.all(clients.map((client, i) => sendAll(client, names[i], names[(i + 1) % names.length])));
  await waitForDeliveries();
  const durationMs = performance.now() - start;

  for (const client of clients) {
    client.close();
  }
  const summary = summarize(durationMs);
  printSummary(summary, writeCsv(summary));
  process.exit(0); // held poll requests would otherwise keep the program alive
}

main().catch((err) => {
  console.error('Load test failed:', err.message);
  process.exit(1);
});
