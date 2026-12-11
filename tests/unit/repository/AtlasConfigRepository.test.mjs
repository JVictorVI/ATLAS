import assert from "node:assert/strict";
import { describe, test } from "node:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { createStorageEnvironment } from "../../helpers/storage-environment.mjs";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const load = await loadTypeScript("src/repository/AtlasConfigRepository.ts");
const loadDefaults = await loadTypeScript("src/repository/AtlasConfigDefaults.ts");
function create(t) {
  const h = createStorageEnvironment(t);
  const defaults = new (loadDefaults({}).AtlasConfigDefaults)();
  const repository = new (load({}).AtlasConfigRepository)(h.context, defaults);
  return { ...h, defaults, repository };
}

describe("AtlasConfigRepository", () => {
  test("first load creates configuration in global storage rather than the extension installation", t => {
    const h = create(t);
    const config = h.repository.load();
    assert.equal(config.version, "1.0.0");
    assert.equal(JSON.parse(h.read("storage/config/atlas-config.json")).version, config.version);
    assert.equal(fs.existsSync(path.join(h.extension, "config/atlas-config.json")), false);
  });

  test("saved preferences survive a new repository instance", t => {
    const h = create(t);
    const config = h.repository.load();
    config.ui.sideBarLocation = "right";
    config.custom.localEngine.timeout = 77;
    h.repository.save(config);
    const reopened = new (load({}).AtlasConfigRepository)(h.context, h.defaults);
    assert.equal(reopened.load().ui.sideBarLocation, "right");
    assert.equal(reopened.load().custom.localEngine.timeout, 77);
  });

  test("legacy configuration is copied once and incomplete settings gain defaults", t => {
    const h = create(t);
    const legacy = JSON.stringify({ ui: { sideBarLocation: "right" }, cloudConfigs: { timeout: 99 } });
    h.write("extension/config/atlas-config.json", legacy);
    const config = h.repository.load();
    assert.equal(config.ui.sideBarLocation, "right");
    assert.equal(config.cloudConfigs.timeout, 99);
    assert.equal(config.rag.chunkSize, h.defaults.createDefaultConfig().rag.chunkSize);
    assert.equal(h.read("extension/config/atlas-config.json"), legacy);
    assert.equal(h.read("storage/config/atlas-config.json"), legacy);
  });

  test("existing global settings take precedence over a legacy configuration", t => {
    const h = create(t);
    h.write("storage/config/atlas-config.json", JSON.stringify({ ui: { sideBarLocation: "right" } }));
    h.write("extension/config/atlas-config.json", JSON.stringify({ ui: { sideBarLocation: "left" } }));
    assert.equal(h.repository.load().ui.sideBarLocation, "right");
  });

  test("malformed JSON recovers to usable defaults and writes valid configuration", t => {
    const h = create(t);
    h.write("storage/config/atlas-config.json", "{broken");
    const config = h.repository.load();
    assert.equal(config.ui.sideBarLocation, "left");
    assert.doesNotThrow(() => JSON.parse(h.read("storage/config/atlas-config.json")));
  });

  test("reset restores defaults on disk as well as in the returned value", t => {
    const h = create(t);
    const config = h.repository.load();
    config.cloudConfigs.timeout = 88;
    h.repository.save(config);
    const reset = h.repository.reset();
    assert.equal(reset.cloudConfigs.timeout, 30);
    assert.equal(h.repository.load().cloudConfigs.timeout, 30);
  });

  test("storage write errors are propagated instead of reporting a successful save", t => {
    const h = create(t);
    fs.mkdirSync(path.join(h.storage, "config/atlas-config.json"), { recursive: true });
    assert.throws(() => h.repository.save(h.defaults.createDefaultConfig()));
  });
});
