import assert from "node:assert/strict";
import { test } from "node:test";
import { handleTerminalSelectionCopy } from "../client/src/lib/terminalSelection";

test("Ctrl+C copies selected output without forwarding an interrupt", async () => {
  let copied = "";
  let prevented = false;
  const event = {
    type: "keydown", key: "c", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false,
    preventDefault: () => { prevented = true; }, stopPropagation: () => {},
  };
  assert.equal(handleTerminalSelectionCopy(event, () => "selected output\n", async (value) => { copied = value; }, (error) => assert.fail(String(error))), false);
  assert.equal(prevented, true);
  assert.equal(copied, "selected output\n");
  const denial = new Error("clipboard denied");
  const errors: unknown[] = [];
  assert.equal(handleTerminalSelectionCopy(event, () => "selected output", async () => { throw denial; }, (error) => errors.push(error)), false);
  await Promise.resolve();
  assert.deepEqual(errors, [denial]);
});

test("Ctrl+C without a selection passes through to xterm", () => {
  const event = {
    type: "keydown", key: "c", ctrlKey: true, altKey: false, shiftKey: false, metaKey: false,
    preventDefault: () => assert.fail("default prevented"), stopPropagation: () => assert.fail("propagation stopped"),
  };
  assert.equal(handleTerminalSelectionCopy(event, () => "", async () => assert.fail("unexpected clipboard write"), (error) => assert.fail(String(error))), true);
});
