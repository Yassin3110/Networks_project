// server.js
// Entry point: starts the server. Run with "node server/server.js".
// - Starts ONE HTTP server on port 3000, listening on all network interfaces (0.0.0.0).
// - Serves the files in the client/ folder, so phones can open the web page.
// - Sends POST /send and GET /poll to the long-polling transport (transport-poll.js).
// - GET /stats returns live numbers as JSON; GET /dashboard shows them on a page.
// - Attaches the WebSocket transport (transport-ws.js) to the same port.
//   All message logic lives in core.js.
// - On startup, prints this laptop's LAN IPv4 addresses so you know what to
//   type into the phone's browser.

// "require" loads a module, like "import" in Java.
// http, fs, path and os are built into Node.js; the './...' ones are our own files.
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const transportWs = require('./transport-ws');
const transportPoll = require('./transport-poll');
const stats = require('./stats');
const core = require('./core');

const PORT = 3000;
const HOST = '0.0.0.0'; // 0.0.0.0 means "accept connections on every network card", not just localhost

// Absolute path of the client/ folder. __dirname is the folder this file is in (server/).
const CLIENT_DIR = path.join(__dirname, '..', 'client');
const PROTOCOLS_DIR = path.join(__dirname, '..', 'protocols');
const DASHBOARD_FILE = path.join(__dirname, 'dashboard.html');

// File extension -> Content-Type header, so the browser knows how to treat each file.
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

// ---------- Static files ----------

// Answers an HTTP request by sending a file from client/ (or a 404 error).
function serveStaticFile(req, res) {
  // req.url is e.g. "/index.html?x=1". Keep only the path part, before the "?".
  let urlPath = req.url.split('?')[0];
  if (urlPath === '/') {
    urlPath = '/index.html';
  }

  // Turn "%20" style codes back into normal characters. A malformed code
  // (like "%zz") makes decodeURIComponent throw, so we catch that.
  try {
    urlPath = decodeURIComponent(urlPath);
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    res.end('Bad request');
    return;
  }

  // Build the full file path, then make sure it is still INSIDE client/.
  // This blocks tricks like "/../server/server.js" from reading other files.
  let baseDir = CLIENT_DIR;
  if (urlPath.startsWith('/protocols/')) {
    baseDir = PROTOCOLS_DIR;
    urlPath = urlPath.slice('/protocols'.length);
  }
  const filePath = path.join(baseDir, urlPath);
  if (!filePath.startsWith(baseDir + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }

  // Read the file. Node does this asynchronously: the function we pass in
  // (a "callback", similar to a Java lambda) runs later, when reading finishes.
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    const type = CONTENT_TYPES[path.extname(filePath)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    res.end(data);
  });
}

// ---------- Startup ----------

// Returns this computer's LAN IPv4 addresses, e.g. ["192.168.1.15"].
function getLanAddresses() {
  const addresses = [];
  const interfaces = os.networkInterfaces(); // { "Wi-Fi": [ {address, family, internal}, ... ], ... }
  for (const name of Object.keys(interfaces)) {
    for (const info of interfaces[name]) {
      // Skip IPv6 and the internal loopback address (127.0.0.1).
      if (info.family === 'IPv4' && !info.internal) {
        addresses.push(info.address);
      }
    }
  }
  return addresses;
}

function printAddresses() {
  console.log('Server running. Open one of these from a phone on the same Wi-Fi:');
  console.log('  http://localhost:' + PORT + '   (this laptop only)');
  for (const address of getLanAddresses()) {
    console.log('  http://' + address + ':' + PORT);
  }
}

// ---------- Live stats ----------

// GET /stats: the current numbers as JSON, plus one entry per logged-in
// connection: phones = [{ user, transport: "ws"|"poll", format: "json"|"pipe", address, since }].
function sendStats(res) {
  const body = {
    onlineUsers: core.countOnlineUsers(),
    wsClients: transportWs.countClients(),
    heldPolls: transportPoll.countHeldPolls(),
    totalMessages: stats.totalMessages(),
    messagesPerSecond: stats.messagesPerSecond(),
    phones: transportWs.listPhones().concat(transportPoll.listPhones()),
  };
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

// GET /dashboard: a plain page that shows /stats, refreshed every second.
function sendDashboard(res) {
  fs.readFile(DASHBOARD_FILE, (err, data) => {
    if (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Dashboard file missing');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(data);
  });
}

// ---------- Routing ----------

// Every normal HTTP request comes here: first /stats and /dashboard, then the
// polling transport (/send and /poll); anything else is a file from client/.
function handleHttpRequest(req, res) {
  const urlPath = req.url.split('?')[0];
  if (urlPath === '/stats') {
    sendStats(res);
  } else if (urlPath === '/dashboard') {
    sendDashboard(res);
  } else if (!transportPoll.handleRequest(req, res)) {
    serveStaticFile(req, res);
  }
}

// One HTTP server handles normal requests...
const httpServer = http.createServer(handleHttpRequest);
transportPoll.start();

// ...and the WebSocket server shares it. A WebSocket connection starts as an
// HTTP request with an "Upgrade: websocket" header; ws takes those over.
transportWs.attach(httpServer);

httpServer.listen(PORT, HOST, printAddresses);
