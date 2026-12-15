import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const load = await loadTypeScript("src/services/AtlasRuntimeLog.ts");
function create(t) {
  const h = { channels: [], registrations: [] };
  t.mock.timers.enable({ apis: ["Date"], now: 1700000000000 });
  Object.assign(h, load({
    window: { createOutputChannel(name) {
      const channel = {
        name, lines: [], shows: [], disposed: false,
        appendLine(line) { if (h.appendError) { throw h.appendError; } assert.equal(this.disposed, false); this.lines.push(line); },
        show(preserveFocus) { assert.equal(this.disposed, false); this.shows.push(preserveFocus); },
        dispose() { this.disposed = true; },
      };
      h.channels.push(channel); return channel;
    } },
    commands: { registerCommand(id, callback) {
      const registration = { id, callback, disposed: false, dispose() { this.disposed = true; } };
      h.registrations.push(registration); return registration;
    } },
  }));
  h.initialize = () => { const context = { subscriptions: [] }; h.initializeAtlasRuntimeLog(context); return context; };
  h.dispose = context => { for (const disposable of context.subscriptions) { disposable.dispose(); } };
  h.log = (error, service = "Engine local") => h.logAtlasRuntimeError(service, error);
  return h;
}

describe("AtlasRuntimeLog", () => {
  test("logging before initialization is harmless and creates no output channel", t => {
    const h = create(t); assert.doesNotThrow(() => h.log(new Error("Before initialization")));
    assert.deepEqual(h.channels, []); assert.deepEqual(h.registrations, []);
  });

  test("initializes the ATLAS channel and registers its command and cleanup subscriptions", t => {
    const h = create(t); const context = h.initialize();
    assert.equal(h.channels.length, 1); assert.equal(h.channels[0].name, "ATLAS");
    assert.equal(h.registrations[0].id, "atlas.mostrarLogs");
    assert.equal(context.subscriptions.length, 3);
    assert.ok(context.subscriptions.includes(h.channels[0])); assert.ok(context.subscriptions.includes(h.registrations[0]));
  });

  test("writes timestamp, service and message without automatically showing the panel", t => {
    const h = create(t); h.initialize(); h.log(new Error("Cannot start runtime"), "ChromaDB");
    assert.deepEqual(h.channels[0].lines, ["[2023-11-14T22:13:20.000Z] [ChromaDB] Cannot start runtime"]);
    assert.deepEqual(h.channels[0].shows, []);
  });

  test("timestamps each distinct error when it is logged", t => {
    const h = create(t); h.initialize(); h.log(new Error("First")); t.mock.timers.tick(1500); h.log(new Error("Second"));
    assert.match(h.channels[0].lines[1], /^\[2023-11-14T22:13:21\.500Z\]/);
  });

  test("deduplicates the same error instance even when propagated through different services", t => {
    const h = create(t); h.initialize(); const error = new Error("Shared startup failure");
    h.log(error); h.log(error); h.log(error, "ChromaDB"); assert.equal(h.channels[0].lines.length, 1);
  });

  test("distinct errors with identical messages remain separate log entries", t => {
    const h = create(t); h.initialize(); h.log(new Error("Failure")); h.log(new Error("Failure"));
    assert.equal(h.channels[0].lines.length, 2);
  });

  test("an error ignored before initialization can still be logged after initialization", t => {
    const h = create(t); const error = new Error("Startup failed"); h.log(error); h.initialize(); h.log(error);
    assert.equal(h.channels[0].lines.length, 1);
  });

  test("preserves Unicode and multiline diagnostics literally", t => {
    const h = create(t); h.initialize(); h.log(new Error("Falha 🧠\nEACCES: diretório indisponível"), "Engine ç");
    assert.equal(h.channels[0].lines[0], "[2023-11-14T22:13:20.000Z] [Engine ç] Falha 🧠\nEACCES: diretório indisponível");
  });

  test("the registered command shows the output while preserving editor focus", t => {
    const h = create(t); h.initialize(); h.registrations[0].callback();
    assert.deepEqual(h.channels[0].shows, [true]);
  });

  test("disposing context releases output and command and makes later callbacks harmless", t => {
    const h = create(t); const context = h.initialize(); h.dispose(context);
    assert.equal(h.channels[0].disposed, true); assert.equal(h.registrations[0].disposed, true);
    assert.doesNotThrow(() => h.log(new Error("After disposal")));
    assert.doesNotThrow(() => h.registrations[0].callback()); assert.deepEqual(h.channels[0].lines, []);
  });

  test("disposing an older initialization cannot clear the currently active output channel", t => {
    const h = create(t); const old = h.initialize(); const current = h.initialize(); h.dispose(old);
    h.log(new Error("Current channel")); h.registrations[1].callback();
    assert.equal(h.channels[0].disposed, true); assert.equal(h.channels[1].disposed, false);
    assert.equal(h.channels[1].lines.length, 1); assert.deepEqual(h.channels[1].shows, [true]);
    h.dispose(current); assert.doesNotThrow(() => h.log(new Error("Disposed")));
  });

  test("an output write failure does not replace the runtime failure and allows a later retry", t => {
    const h = create(t); h.initialize(); const error = new Error("Original runtime failure"); h.appendError = new Error("Output unavailable");
    assert.doesNotThrow(() => h.log(error)); h.appendError = null; h.log(error);
    assert.equal(h.channels[0].lines.length, 1); assert.match(h.channels[0].lines[0], /Original runtime failure$/);
  });
});
