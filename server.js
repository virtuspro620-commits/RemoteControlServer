
const express = require("express");
const http = require("http");
const WebSocket = require("ws");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);

const wss = new WebSocket.Server({
  server,
  maxPayload: 1024 * 1024
});

const rooms = new Map();

app.get("/", (req, res) => {
  res.send("Remote Control Server is running");
});

app.get("/health", (req, res) => {
  res.json({ status: "online" });
});

function send(ws, data) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

function validCode(code) {
  return typeof code === "string" &&
    /^[A-Z0-9]{8}$/.test(code);
}

wss.on("connection", (ws) => {
  let room = null;
  let role = null;
  let approved = false;

  ws.on("message", (raw) => {
    let msg;

    try {
      msg = JSON.parse(raw.toString());
    } catch {
      send(ws, { type: "error", message: "Invalid JSON" });
      return;
    }

    if (!msg || typeof msg.type !== "string") {
      send(ws, { type: "error", message: "Invalid message" });
      return;
    }

    // Управляемый телефон создаёт комнату.
    if (msg.type === "create" && !room) {
      const code = crypto.randomBytes(4)
        .toString("hex").toUpperCase();

      room = code;
      role = "host";
      approved = false;

      rooms.set(code, { host: ws, controller: null });

      send(ws, {
        type: "created",
        code
      });
      return;
    }

    // Управляющий телефон подключается по коду.
    if (msg.type === "join" && !room) {
      const code = msg.code;

      if (!validCode(code) || !rooms.has(code)) {
        send(ws, { type: "error", message: "Room not found" });
        return;
      }

      const data = rooms.get(code);

      if (data.controller) {
        send(ws, { type: "error", message: "Room is busy" });
        return;
      }

      room = code;
      role = "controller";
      data.controller = ws;

      send(ws, { type: "waiting_approval" });
      send(data.host, { type: "connection_request" });
      return;
    }

    if (!room || !rooms.has(room)) {
      send(ws, { type: "error", message: "Not connected to a room" });
      return;
    }

    const data = rooms.get(room);

    // Владелец телефона явно разрешает подключение.
    if (msg.type === "approve" && role === "host") {
      if (!data.controller) return;

      approved = true;
      data.approved = true;

      send(data.controller, { type: "approved" });
      send(ws, { type: "controller_approved" });
      return;
    }

    if (msg.type === "deny" && role === "host") {
      send(data.controller, { type: "denied" });
      data.controller.close();
      data.controller = null;
      return;
    }

    if (msg.type === "stop" && role === "host") {
      send(data.controller, { type: "stopped" });
      data.controller.close();
      rooms.delete(room);
      room = null;
      return;
    }

    if (!data.approved) {
      send(ws, { type: "error", message: "Owner approval required" });
      return;
    }

    // Разрешённые сообщения сигнализации и управления.
    const allowed = [
      "offer",
      "answer",
      "ice",
      "control",
      "screen_status"
    ];

    if (!allowed.includes(msg.type)) {
      send(ws, { type: "error", message: "Unknown message type" });
      return;
    }

    const target = role === "host"
      ? data.controller
      : data.host;

    if (target) {
      send(target, {
        type: msg.type,
        data: msg.data
      });
    }
  });

  ws.on("close", () => {
    if (!room || !rooms.has(room)) return;

    const data = rooms.get(room);

    if (role === "host") {
      if (data.controller) {
        send(data.controller, { type: "host_disconnected" });
        data.controller.close();
      }
      rooms.delete(room);
    } else if (role === "controller") {
      data.controller = null;
      data.approved = false;
      send(data.host, { type: "controller_disconnected" });
    }
  });
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, "0.0.0.0", () => {
  console.log("Remote Control server running on port " + PORT);
});
