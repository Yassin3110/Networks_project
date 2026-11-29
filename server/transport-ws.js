// transport-ws.js
// Protocol A: JSON over WebSocket.
// A thin adapter between WebSocket connections and core.js:
// - turns incoming text into JSON objects (a bad message never crashes the server),
// - gives the core a send function for each connection,
// - removes a user from the core when their connection closes or dies.
// It also "pings" every connection regularly, so a phone that vanished
// without closing properly (Wi-Fi lost, battery died) is detected and removed.

const { WebSocketServer, WebSocket } = require('ws');
const core = require('./core');

const HEARTBEAT_MS = 10000; // check every 10 seconds that each phone is still there

// Turns text into an object. Returns null if the text is not a JSON object.
function parseJsonObject(text) {
  try {
    const value = JSON.parse(text); // throws an exception on bad JSON, like in Java
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      return value;
    }
    return null; // valid JSON, but not an object (e.g. "5" or "[1,2]")
  } catch (err) {
    return null;
  }
}

// Called for every message from one client.
// "client" holds this connection's info: { socket, address, username, send }.
function handleMessage(client, data) {
  const message = parseJsonObject(data.toString());
  if (message === null) {
    client.send(core.makeError(null, client.username, 'Message must be a JSON object'));
    return;
  }
  if (message.type === 'hello') {
    handleHello(client, message);
    return;
  }
  if (client.username === null) {
    client.send(core.makeError(message.id || null, null, 'Send a hello message first'));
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
}

// Called when the connection closes for ANY reason (normal close, crash, heartbeat timeout).
// Only this one client is removed; everybody else keeps working.
function handleClose(client) {
  console.log('[ws] disconnected:', client.address, client.username || '(no hello yet)');
  if (client.username !== null) {
    core.unregisterUser(client.username, client.send);
  }
}

// Called once for every new WebSocket connection.
function handleConnection(socket, req) {
  const client = {
    socket: socket,
    address: req.socket.remoteAddress + ':' + req.socket.remotePort,
    username: null, // unknown until the client sends "hello"
    send: null,
  };

  // The send function the core uses to push a message to this phone.
  client.send = (message) => {
    if (socket.readyState !== WebSocket.OPEN) {
      return false; // connection is closing or closed
    }
    socket.send(JSON.stringify(message));
    return true;
  };

  console.log('[ws] connected:', client.address);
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

// Attaches the WebSocket server to the existing HTTP server (same port).
function attach(httpServer) {
  const wsServer = new WebSocketServer({ server: httpServer });
  wsServer.on('connection', handleConnection);
  setInterval(() => checkHeartbeats(wsServer), HEARTBEAT_MS);
}

module.exports = { attach };
