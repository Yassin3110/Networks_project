// transport-ws.js
// Protocol A: WebSocket (messages in JSON or pipe format, see docs/protocol.md).
// A thin adapter between WebSocket connections and core.js:
// - turns incoming text into JSON objects (a bad message never crashes the server),
// - gives the core a send function for each connection,
// - removes a user from the core when their connection closes or dies.
// It also "pings" every connection regularly, so a phone that vanished
// without closing properly (Wi-Fi lost, battery died) is detected and removed.

const { WebSocketServer, WebSocket } = require('ws');
const core = require('./core');
const json = require('../protocols/json');
const pipe = require('../protocols/pipe');

// Check every 5 seconds that each phone is still there. A phone that misses
// one ping is closed at the next check, so a dead phone is removed within 5-10 s.
const HEARTBEAT_MS = 5000;

// Called for every message from one client.
// "client" holds this connection's info: { socket, address, username, send }.
function handleMessage(client, data) {
  const message = client.protocol.decode(data.toString());
  if (message === null) {
    client.send(core.makeError(null, client.username, 'Message could not be decoded as ' + client.protocol.name));
    return;
  }
  if (message.type === 'hello') {
    handleHello(client, message);
    return;
  }
  // Creating an account is the only thing allowed before logging in.
  if (message.type === 'register') {
    core.handleRegister(message, client.send);
    return;
  }
  if (client.username === null) {
    client.send(core.makeError(message.id || null, null, 'Log in first: send a hello with your password'));
    return;
  }
  // A client may only send messages in its own name.
  if (message.from !== client.username) {
    client.send(core.makeError(message.id || null, client.username, '"from" must be your own username'));
    return;
  }
  core.handleIncoming(message, client.send);
}

function handleHello(client, message) {
  if (client.username !== null) {
    client.send(core.makeError(message.id || null, client.username, 'Already logged in as ' + client.username));
    return;
  }
  client.username = core.handleHello(message, client.send);
  if (client.username !== null) {
    client.since = Date.now(); // logged in: from now on it shows in the phone list
  }
}

// Called when the connection closes for ANY reason (normal close, crash, heartbeat timeout).
// Only this one client is removed; everybody else keeps working.
function handleClose(client) {
  clients.delete(client);
  console.log('[ws] disconnected:', client.address, client.username || '(no hello yet)');
  if (client.username !== null) {
    core.unregisterUser(client.username, client.send);
  }
}

function pickProtocol(req) {
  const format = new URL(req.url, 'http://localhost').searchParams.get('format');
  return format === 'pipe' ? pipe : json;
}

// Every open connection's client object, for the phone list. (Java: HashSet<Client>)
const clients = new Set();

// "::ffff:192.168.1.23" (IPv4 written as IPv6) -> "192.168.1.23"
function plainAddress(address) {
  return String(address || '').replace(/^::ffff:/, '');
}

// Called once for every new WebSocket connection.
function handleConnection(socket, req) {
  const client = {
    socket: socket,
    address: req.socket.remoteAddress + ':' + req.socket.remotePort,
    ip: plainAddress(req.socket.remoteAddress),
    username: null, // unknown until the client sends "hello"
    since: null,    // when the hello was accepted
    send: null,
    protocol: pickProtocol(req),
  };
  clients.add(client);

  // The send function the core uses to push a message to this phone.
  client.send = (message) => {
    if (socket.readyState !== WebSocket.OPEN) {
      return false; // connection is closing or closed
    }
    socket.send(client.protocol.encode(message));
    return true;
  };

  console.log('[ws] connected:', client.address, 'using', client.protocol.name);
  socket.isAlive = true; // JavaScript lets us add our own field to an object
  socket.on('pong', () => { socket.isAlive = true; });
  socket.on('message', (data) => handleMessage(client, data));
  socket.on('close', () => handleClose(client));
  // Without an 'error' listener, a socket error would crash the whole server.
  // ws always fires 'close' after 'error', so cleanup happens in handleClose.
  socket.on('error', (err) => console.log('[ws] error:', client.address, err.message));
}

// Every HEARTBEAT_MS: any socket that did not answer the previous ping is
// considered dead and is closed. Browsers answer pings automatically.
function checkHeartbeats(wsServer) {
  for (const socket of wsServer.clients) {
    if (socket.isAlive === false) {
      socket.terminate(); // closes it immediately; this fires 'close'
      continue;
    }
    socket.isAlive = false;
    socket.ping();
  }
}

// The WebSocket server, created by attach(). Kept here so countClients can read it.
let wsServer = null;

// Attaches the WebSocket server to the existing HTTP server (same port).
function attach(httpServer) {
  wsServer = new WebSocketServer({ server: httpServer });
  wsServer.on('connection', handleConnection);
  setInterval(() => checkHeartbeats(wsServer), HEARTBEAT_MS);
}

// For the live stats: how many WebSocket connections are open right now.
// wsServer.clients is a Set of all open sockets, kept up to date by ws.
function countClients() {
  return wsServer === null ? 0 : wsServer.clients.size;
}

// For GET /stats: one entry per logged-in WebSocket connection.
function listPhones() {
  const phones = [];
  for (const client of clients) {
    if (client.username !== null) {
      phones.push({ user: client.username, transport: 'ws', format: client.protocol.name, address: client.ip, since: client.since });
    }
  }
  return phones;
}

module.exports = { attach, countClients, listPhones };
