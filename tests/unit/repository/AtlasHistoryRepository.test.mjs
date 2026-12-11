import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createStorageEnvironment } from "../../helpers/storage-environment.mjs";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const load = await loadTypeScript("src/repository/AtlasHistoryRepository.ts");
function create(t) {
  const h = createStorageEnvironment(t);
  return { ...h, repository: new (load({}).AtlasHistoryRepository)(h.context) };
}
const session = (id, title = id) => ({ id, title, messages: [], architecturalSummary: "", lastSummarizedIndex: 0, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" });

describe("AtlasHistoryRepository", () => {
  test("a fresh history is persisted as an empty versioned store", t => {
    const h = create(t);
    assert.deepEqual(h.repository.getAllSessions(), []);
    assert.equal(JSON.parse(h.read("storage/config/atlas-history.json")).version, "1.0.0");
  });

  test("inserting and updating sessions preserves other sessions and their messages", t => {
    const h = create(t);
    h.repository.saveSession(session("one"));
    h.repository.saveSession(session("two"));
    const updated = session("one", "Renamed");
    updated.messages.push({ role: "user", content: "Keep this message" });
    h.repository.saveSession(updated);
    assert.equal(h.repository.getAllSessions().length, 2);
    assert.equal(h.repository.getSession("one").messages[0].content, "Keep this message");
    assert.equal(h.repository.getSession("two").title, "two");
  });

  test("deleting a session leaves unrelated history intact and tolerates a missing ID", t => {
    const h = create(t);
    h.repository.saveSession(session("one"));
    h.repository.saveSession(session("two"));
    h.repository.deleteSession("one");
    h.repository.deleteSession("missing");
    assert.equal(h.repository.getSession("one"), null);
    assert.deepEqual(h.repository.getAllSessions().map(item => item.id), ["two"]);
  });

  test("legacy history migrates without modifying its source file", t => {
    const h = create(t);
    const legacy = JSON.stringify({ version: "1.0.0", sessions: [session("legacy")] });
    h.write("extension/config/atlas-history.json", legacy);
    assert.equal(h.repository.getSession("legacy").title, "legacy");
    assert.equal(h.read("extension/config/atlas-history.json"), legacy);
  });

  test("global history takes precedence over legacy sessions", t => {
    const h = create(t);
    h.write("storage/config/atlas-history.json", JSON.stringify({ sessions: [session("current")] }));
    h.write("extension/config/atlas-history.json", JSON.stringify({ sessions: [session("legacy")] }));
    assert.equal(h.repository.getSession("current").id, "current");
    assert.equal(h.repository.getSession("legacy"), null);
  });

  test("corrupt history recovers and non-array session data is normalized", t => {
    const h = create(t);
    h.write("storage/config/atlas-history.json", "{invalid");
    assert.deepEqual(h.repository.load().sessions, []);
    assert.doesNotThrow(() => JSON.parse(h.read("storage/config/atlas-history.json")));
    h.write("storage/config/atlas-history.json", JSON.stringify({ sessions: { invalid: true } }));
    assert.deepEqual(h.repository.load().sessions, []);
  });

  test("changing a loaded session does not persist until it is explicitly saved", t => {
    const h = create(t);
    h.repository.saveSession(session("one"));
    h.repository.getSession("one").title = "Unsaved";
    assert.equal(h.repository.getSession("one").title, "one");
  });
});
