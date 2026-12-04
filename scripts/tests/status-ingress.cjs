const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const WebSocket = require("/app/node_modules/ws");

const headers = { Authorization: `Bearer ${process.env.SP_STATUS_TOKEN}` };

async function snapshot() {
  const ws = new WebSocket("wss://sp.install.test/status/ws", { headers, ca: readFileSync("/test-ca.crt"), handshakeTimeout: 5000 });
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for a status snapshot")), 25000);
      ws.on("error", reject);
      ws.on("message", (raw) => {
        const message = JSON.parse(String(raw));
        if (message.type !== "snapshot") return;
        clearTimeout(timer);
        assert.deepEqual(Object.keys(message.data).sort(), ["actions", "alerts", "host", "projects"]);
        resolve();
      });
      ws.once("close", () => { clearTimeout(timer); reject(new Error("Status connection closed")); });
    });
  } finally { ws.terminate(); }
}

async function rejectCleartext() {
  const ws = new WebSocket("ws://stackport:3000/status/ws", { headers, handshakeTimeout: 5000 });
  try {
    await new Promise((resolve, reject) => {
      ws.once("open", () => reject(new Error("Cross-container plaintext WebSocket was accepted")));
      ws.once("error", (error) => error.message.includes("403") ? resolve() : reject(error));
    });
  } finally { if (ws.readyState !== ws.CLOSED) ws.terminate(); }
}

(process.argv.includes("--cleartext") ? rejectCleartext() : snapshot()).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
