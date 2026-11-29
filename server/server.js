// server.js
// Phase 1: echo server and network check.
// - Starts ONE HTTP server on port 3000, listening on all network interfaces (0.0.0.0).
// - Serves the files in the client/ folder, so phones can open the web page.
// - Attaches a WebSocket server to the same port. Every message it receives
//   is sent straight back (echoed) to the same client.
// - On startup, prints this laptop's LAN IPv4 addresses so you know what to
//   type into the phone's browser.

// "require" loads a module, like "import" in Java.
// http, fs, path and os are built into Node.js. ws is the package we installed.
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { WebSocketServer } = require('ws');

const PORT = 3000;
const HOST = '0.0.0.0'; // 0.0.0.0 means "accept connections on every network card", not just localhost

// Absolute path of the client/ folder. __dirname is the folder this file is in (server/).
const CLIENT_DIR = path.join(__dirname, '..', 'client');

// File extension -> Content-Type header, so the browser knows how to treat each file.
const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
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
  const filePath = path.join(CLIENT_DIR, urlPath);
  if (!filePath.startsWith(CLIENT_DIR + path.sep)) {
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

// ---------- WebSocket echo ----------

// Called once for every new WebSocket connection. "socket" is that one client's connection.
function handleWebSocketConnection(socket, req) {
  const clientAddress = req.socket.remoteAddress + ':' + req.socket.remotePort;
  console.log('[ws] connected:', clientAddress);

  // Runs every time this client sends us a message: send the same text back.
  socket.on('message', (data) => {
    const text = data.toString();
    console.log('[ws] from', clientAddress, ':', text);
    socket.send(text);
  });

  // Runs when the connection closes (tab closed, phone Wi-Fi dropped, etc.).
  socket.on('close', () => {
    console.log('[ws] disconnected:', clientAddress);
  });

  // Runs if the connection fails. Logging it stops the error from crashing the server.
  socket.on('error', (err) => {
    console.log('[ws] error from', clientAddress, ':', err.message);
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

// One HTTP server handles normal page requests...
const httpServer = http.createServer(serveStaticFile);

// ...and the WebSocket server shares it. A WebSocket connection starts as an
// HTTP request with an "Upgrade: websocket" header; ws takes those over.
const wsServer = new WebSocketServer({ server: httpServer });
wsServer.on('connection', handleWebSocketConnection);

httpServer.listen(PORT, HOST, printAddresses);
