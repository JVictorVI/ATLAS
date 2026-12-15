import assert from "node:assert/strict";
import fs from "node:fs";
import * as path from "node:path";
import { describe, test } from "node:test";
import { createExtensionEnvironment as create } from "../helpers/extension-environment.mjs";
import { projectRoot } from "../helpers/load-typescript.mjs";
import { deferred, until } from "../helpers/async.mjs";

const manifest = JSON.parse(fs.readFileSync(path.join(projectRoot, "package.json"), "utf8"));

describe("extension", () => {
  test("activation initializes logging before constructing the provider with the extension context", t => {
    const h = create(t); assert.equal(h.activate(), undefined);
    assert.equal(h.output.channelName, "ATLAS"); assert.equal(h.providers.length, 1); assert.equal(h.providers[0].context, h.context);
    assert.ok(h.timeline.indexOf("output") < h.timeline.indexOf("provider")); assert.ok(h.timeline.indexOf("provider") < h.timeline.indexOf("view"));
    assert.ok(h.commands.has("atlas.mostrarLogs"));
  });

  test("registers the declared chat view with the same provider and retained hidden context", t => {
    const h = create(t); h.activate();
    const contributedViews = Object.values(manifest.contributes.views).flat().map(view => view.id);
    assert.ok(contributedViews.includes(h.view.id)); assert.equal(h.view.id, "atlas-chat.view"); assert.equal(h.view.provider, h.providers[0]);
    assert.deepEqual(h.view.options, { webviewOptions: { retainContextWhenHidden: true } });
    assert.ok(h.context.subscriptions.includes(h.view.disposable));
  });

  test("activation remains lazy until an explicit download command or relevant configuration event", t => {
    const h = create(t); h.activate(); assert.equal(h.providers[0].downloads, 0); assert.equal(h.providers[0].syncs, 0);
    assert.equal(h.errors.length, 0);
  });

  test("keeps pre-existing extension subscriptions and owns the new registrations", t => {
    const h = create(t); const existing = { dispose() {} }; h.context.subscriptions.push(existing); h.activate();
    assert.equal(h.context.subscriptions[0], existing);
    assert.ok(h.context.subscriptions.includes(h.configurationRegistration));
    for (const registration of h.commands.values()) { assert.ok(h.context.subscriptions.includes(registration.disposable)); }
  });

  test("a change to workbench.sideBar.location synchronizes the existing provider", async t => {
    const h = create(t); const providers = []; h.synchronize = async provider => { providers.push(provider); }; h.activate();
    assert.deepEqual(h.changeConfiguration(key => key === "workbench.sideBar.location"), ["workbench.sideBar.location"]);
    await until(() => providers.length === 1); assert.equal(providers[0], h.providers[0]); assert.equal(h.providers.length, 1);
  });

  test("unrelated configuration changes do not synchronize or download an engine", t => {
    const h = create(t); h.activate(); assert.deepEqual(h.changeConfiguration(false), ["workbench.sideBar.location"]);
    assert.equal(h.providers[0].syncs, 0); assert.equal(h.providers[0].downloads, 0);
  });

  test("rejected layout synchronization is logged and later changes can still succeed", async t => {
    const h = create(t); const error = new Error("Move failed"); h.synchronize = async () => { throw error; }; h.activate();
    assert.doesNotThrow(() => h.changeConfiguration(true)); await until(() => h.errors.length === 1);
    assert.match(h.errors[0][0], /sincronizar a posição/); assert.equal(h.errors[0][1], error);
    h.synchronize = async () => {}; h.changeConfiguration(true); await Promise.resolve();
    assert.equal(h.providers[0].syncs, 2); assert.equal(h.errors.length, 1);
  });

  test("the declared download command delegates to the provider only when invoked", async t => {
    const h = create(t); h.activate(); const command = "atlas.baixarEngineAi";
    assert.ok(manifest.activationEvents.includes(`onCommand:${command}`)); assert.ok(manifest.contributes.commands.some(item => item.command === command));
    await h.invoke(command); assert.equal(h.providers[0].downloads, 1); assert.equal(h.providers[0].syncs, 0);
    assert.equal(h.providers.length, 1);
  });

  test("the download command remains pending until the delegated download finishes", async t => {
    const h = create(t); const operation = deferred(); h.download = () => operation.promise; h.activate();
    let finished = false; const command = h.invoke("atlas.baixarEngineAi").then(() => { finished = true; });
    await Promise.resolve(); assert.equal(finished, false); operation.resolve(); await command; assert.equal(finished, true);
  });

  test("a download failure reaches the command caller unchanged and does not disable the command", async t => {
    const h = create(t); const error = new Error("Download failed"); h.download = async () => { throw error; }; h.activate();
    await assert.rejects(h.invoke("atlas.baixarEngineAi"), candidate => candidate === error);
    h.download = async () => {}; await h.invoke("atlas.baixarEngineAi"); assert.equal(h.providers[0].downloads, 2);
  });

  test("the log command opens the actual runtime-log collaborator's channel", t => {
    const h = create(t); h.activate(); h.invoke("atlas.mostrarLogs"); assert.deepEqual(h.output.showCalls, [true]);
  });

  test("disposing the context releases the provider, view, commands, configuration listener and log output", t => {
    const h = create(t); h.activate(); const registrations = [...h.commands.values()]; h.dispose();
    assert.equal(h.providers[0].disposals, 1); assert.equal(h.view.disposable.disposed, true); assert.equal(h.output.disposed, true);
    assert.ok(registrations.every(item => item.disposable.disposed)); assert.equal(h.commands.size, 0); assert.equal(h.listeners.size, 0);
    h.changeConfiguration(true); assert.equal(h.providers[0].syncs, 0);
  });

  for (const failure of ["view", "configuration", "command"]) {
    test(`provider cleanup remains owned by the context if ${failure} registration fails`, t => {
      const h = create(t); const error = new Error(`${failure} registration failed`); h.failures[failure] = error;
      assert.throws(() => h.activate(), candidate => candidate === error); assert.equal(h.providers.length, 1);
      h.dispose(); assert.equal(h.providers[0].disposals, 1); assert.equal(h.listeners.size, 0); assert.equal(h.commands.size, 0);
    });
  }

  test("a constructor failure propagates without registering a view or download command", t => {
    const h = create(t); const error = new Error("Provider initialization failed"); h.failures.constructor = error;
    assert.throws(() => h.activate(), candidate => candidate === error); assert.equal(h.view, undefined); assert.equal(h.providers.length, 0);
    assert.equal(h.commands.has("atlas.baixarEngineAi"), false); h.dispose(); assert.equal(h.output.disposed, true);
  });
});
