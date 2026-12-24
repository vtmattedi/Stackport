import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import vm from "vm";
import ts from "typescript";

const source = fs.readFileSync(path.join(__dirname, "../client/src/sw.ts"), "utf8");
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;

function worker() {
  const handlers: Record<string, (event: unknown) => void> = {};
  const shown: { title: string; options: { body: string; tag?: string; data: { url: string } } }[] = [];
  const opened: string[] = [];
  const navigation: string[] = [];
  const lifecycle: string[] = [];
  const messages: { type: string; url: string }[] = [];
  let focused = 0;
  let windows: object[] = [];
  let navigate: ((options: { request: Request }) => Promise<Response>) | undefined;
  let denylist: RegExp[] = [];
  let offline = false;
  const network: string[] = [];
  const self = {
    __WB_MANIFEST: [{ url: "/index.html", revision: "one" }],
    location: { origin: "https://stackport.example.com" },
    addEventListener: (name: string, handler: (event: unknown) => void) => { handlers[name] = handler; },
    skipWaiting: async () => { lifecycle.push("skipWaiting"); },
    registration: { showNotification: async (title: string, options: typeof shown[number]["options"]) => { shown.push({ title, options }); } },
    clients: {
      matchAll: async () => windows,
      openWindow: async (url: string) => { opened.push(url); },
    },
  };
  const imports: Record<string, unknown> = {
    "workbox-core": { clientsClaim: () => lifecycle.push("clientsClaim"), setCacheNameDetails: () => {} },
    "workbox-precaching": { precacheAndRoute: () => lifecycle.push("precache"), cleanupOutdatedCaches: () => lifecycle.push("cleanup"), createHandlerBoundToURL: () => () => new Response("cached dashboard") },
    "workbox-routing": { NavigationRoute: class {
      constructor(handler: typeof navigate, options: { denylist: RegExp[] }) {
        navigate = handler;
        denylist = options.denylist;
      }
    }, registerRoute: () => {} },
  };
  const fetch = async (request: Request, init: RequestInit) => {
    network.push(request.url);
    assert.equal(init.cache, "no-cache");
    if (offline) throw new Error("offline");
    return new Response("current dashboard");
  };
  vm.runInNewContext(compiled, { self, URL, fetch, MessageChannel, setTimeout, clearTimeout, exports: {}, __APP_VERSION__: "test", require: (name: string) => imports[name] });
  async function fire(name: string, data: object) {
    let completion: Promise<unknown> | undefined;
    handlers[name]({ ...data, waitUntil: (promise: Promise<unknown>) => { completion = promise; } });
    assert.ok(completion, "event keeps the service worker alive until work completes");
    await completion;
  }
  return { shown, opened, navigation, messages, lifecycle, fire, network, sendMessage: (data: unknown) => handlers["message"]({ data }), get focused() { return focused; },
    goOffline() { offline = true; },
    navigate(target: string) {
      const url = new URL(target, self.location.origin);
      if (denylist.some((rule) => rule.test(url.pathname + url.search))) return undefined;
      return navigate?.({ request: new Request(url) });
    },
    /** `answers`: the app is running and goes to the address itself. */
    useWindow(answers = false, url = "https://stackport.example.com/projects") {
      const client = { url, navigate: async (target: string) => { navigation.push(target); return client; }, focus: async () => { focused++; },
        postMessage: (message: { type: string; url: string }, [port]: MessagePort[]) => { if (answers) { messages.push(message); port.postMessage(true); } } };
      windows = [client];
    },
  };
}

test("push is shown by the service worker with its body and internal destination", async () => {
  const sw = worker();
  await sw.fire("push", { data: { json: () => ({ title: "Unhealthy", body: "Check your project", url: "/projects/7", tag: "health:7" }) } });
  assert.equal(sw.shown[0].title, "Unhealthy");
  assert.equal(sw.shown[0].options.body, "Check your project");
  assert.equal(sw.shown[0].options.data.url, "/projects/7");
});

test("malformed and empty pushes still display a safe generic notification", async () => {
  const sw = worker();
  await sw.fire("push", { data: { json: () => { throw new Error("malformed"); } } });
  await sw.fire("push", {});
  assert.equal(sw.shown.length, 2);
  assert.equal(sw.shown[0].title, "Stackport alert");
});

test("versioned incident tags collapse retries while preserving separate incidents", async () => {
  const sw = worker();
  for (const eventKey of ["health_check:7:first", "health_check:7:first", "health_check:7:second"]) {
    await sw.fire("push", { data: { json: () => ({ version: 1, eventKey, title: "Unhealthy", body: "Open Stackport", url: "/projects/7" }) } });
  }
  assert.equal(sw.shown[0].options.tag, sw.shown[1].options.tag);
  assert.notEqual(sw.shown[0].options.tag, sw.shown[2].options.tag);
});

test("a click closes the notification, navigates and focuses an existing Stackport window", async () => {
  const sw = worker();
  sw.useWindow();
  let closed = false;
  await sw.fire("notificationclick", { notification: { data: { url: "/projects/7" }, close: () => { closed = true; } } });
  assert.equal(closed, true);
  assert.equal(sw.focused, 1);
  assert.deepEqual(sw.navigation, ["/projects/7"]);
  assert.deepEqual(sw.opened, []);
});

test("a click lets a running app open the page itself, so nothing unsaved is lost", async () => {
  const sw = worker();
  sw.useWindow(true);
  await sw.fire("notificationclick", { notification: { data: { url: "/projects/7" }, close: () => {} } });
  assert.deepEqual(sw.messages.map(({ type, url }) => ({ type, url })), [{ type: "OPEN_URL", url: "/projects/7" }]);
  assert.equal(sw.focused, 1);
  assert.deepEqual(sw.navigation, []);
  assert.deepEqual(sw.opened, []);
});

test("a click opens Stackport when no window exists and ignores external destinations", async () => {
  for (const [target, expected] of [["/settings/general", "/settings/general"], ["https://evil.example/", "/"], ["//evil.example/", "/"], ["/\\evil.example/", "/"]]) {
    const sw = worker();
    await sw.fire("notificationclick", { notification: { data: { url: target }, close: () => {} } });
    assert.deepEqual(sw.opened, [expected]);
  }
});

test("custom worker precaches and claims clients, but activates only when requested", () => {
  const sw = worker();
  assert.deepEqual(sw.lifecycle, ["precache", "cleanup", "clientsClaim"]);
  sw.sendMessage({ type: "IGNORED" });
  assert.deepEqual(sw.lifecycle, ["precache", "cleanup", "clientsClaim"]);
  sw.sendMessage({ type: "SKIP_WAITING" });
  assert.deepEqual(sw.lifecycle, ["precache", "cleanup", "clientsClaim", "skipWaiting"]);
});

test("OAuth navigations reach the server even with a cached dashboard", () => {
  const sw = worker();
  for (const url of ["/authorize?client_id=fixture", "/oauth/consent?request=fixture", "/register", "/token",
    "/revoke", "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server", "/api", "/mcp", "/health?ready=1"]) {
    assert.equal(sw.navigate(url), undefined, url);
  }
  assert.deepEqual(sw.network, []);
});

test("dashboard navigation revalidates online and falls back to the offline shell", async () => {
  const sw = worker();
  assert.equal(await (await sw.navigate("/"))?.text(), "current dashboard");
  sw.goOffline();
  assert.equal(await (await sw.navigate("/projects/7"))?.text(), "cached dashboard");
  assert.equal(sw.network.length, 2);
});

test("a new service worker defers reload until the active archive transfer finishes", async () => {
  const code = fs.readFileSync(path.join(__dirname, "../client/src/pwa.ts"), "utf8").replace("import.meta.env.PROD", "true");
  const script = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const serviceWorker = Object.assign(new EventTarget(), {
    controller: {},
    register: () => Promise.resolve(Object.assign(new EventTarget(), { update: async () => undefined })),
  });
  let reloads = 0;
  const window = Object.assign(new EventTarget(), {
    location: { reload: () => { reloads++; } },
    setInterval: () => undefined,
  });
  const document = Object.assign(new EventTarget(), { querySelector: () => null });
  const exports = {} as { registerPwa(): void; withoutPwaReload<T>(operation: () => Promise<T>): Promise<T> };
  vm.runInNewContext(script, { exports, window, document, navigator: { serviceWorker, onLine: true }, CustomEvent });
  exports.registerPwa();
  let finish!: () => void;
  const transfer = exports.withoutPwaReload(() => new Promise<void>((resolve) => { finish = resolve; }));
  serviceWorker.controller = {};
  serviceWorker.dispatchEvent(new Event("controllerchange"));
  assert.equal(reloads, 0);
  finish();
  await transfer;
  assert.equal(reloads, 1);
});
