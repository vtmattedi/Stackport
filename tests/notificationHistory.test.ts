import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import app from "../src/app";
import { closeDatabase, initializeDatabase } from "../src/config/database";
import { issueAuthToken } from "../src/modules/identity/sessions";

test("notification history applies the channel filter before the most recent 50 limit", async () => {
  const db = initializeDatabase();
  const insert = db.prepare("INSERT INTO notification_logs (channel, subject, sent_at) VALUES (?, ?, ?)");
  insert.run("web_push", "Earlier push delivery", "2026-12-01 09:00:00");
  for (let index = 0; index < 51; index++) insert.run("email", "Newer email", "2026-12-01 10:00:00");

  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/notifications/logs`;
  const headers = { Authorization: `Bearer ${issueAuthToken("admin")}` };
  try {
    const read = async (query = "") => {
      const res = await fetch(url + query, { headers });
      assert.equal(res.status, 200);
      return await res.json() as { channel: string; subject: string }[];
    };
    const all = await read();
    assert.equal(all.length, 50);
    assert.ok(all.every(({ channel }) => channel === "email"));
    assert.equal((await read("?channel=email")).length, 50);
    const push = await read("?channel=web_push");
    assert.deepEqual(push.map(({ channel, subject }) => [channel, subject]), [["web_push", "Earlier push delivery"]]);
    assert.equal((await fetch(url + "?channel=all", { headers })).status, 400);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
  }
});
