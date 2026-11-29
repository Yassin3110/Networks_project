# Phase 1 network setup

- **Test date:** 29 November 2026
- **Network:** The laptop and phone were connected to the same Wi-Fi.
- **Laptop IPv4 address during the test:** `192.168.1.8`
- **Server port:** `3000`

## Run the test

1. From the `Networks_project` folder, run `node server/server.js`.
2. Leave the server running and open `http://192.168.1.8:3000/` on the phone.
3. Send `hello` from the test page.

## Result

The page loaded on the phone, the WebSocket connected, and the server echoed `hello` back to the phone.

**Firewall:** After restarting the server, the phone reconnected and the echo test passed. No firewall prompt appeared, and no settings were changed during the retest.

## Demo day

Use the LAN address printed when the server starts. The laptop's IP address may change. If the Wi-Fi blocks communication between devices, try a phone hotspot and repeat the test.