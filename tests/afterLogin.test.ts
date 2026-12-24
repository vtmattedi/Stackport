import { test } from "node:test";
import assert from "node:assert/strict";
import { afterLogin } from "../client/src/lib/afterLogin";
test("login defaults to Home and never loops through Login", () => {
  for (const next of [null, "", "/", "/?next=/projects", "/#fragment", "/projects/..", "/%2e"]) assert.equal(afterLogin(next), "/overview", String(next));
});
test("internal deep links survive, including OAuth consent", () => {
  for (const next of ["/projects/12/deploys", "/home", "/oauth/consent?request=abc", "/insights/traffic?x=1#section"]) assert.equal(afterLogin(next), next);
});
test("external and malformed destinations are refused", () => {
  for (const next of ["//evil.example", "https://evil.example", "/\\evil.example", "/\n/evil.example", "projects", "/\u007f", "/a/..//evil.example"]) assert.equal(afterLogin(next), "/overview", next);
});
