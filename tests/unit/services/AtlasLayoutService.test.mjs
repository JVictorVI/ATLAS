import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { deferred } from "../../helpers/async.mjs";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const load = await loadTypeScript("src/services/AtlasLayoutService.ts");
const primary = "workbench.view.extension.atlas-chat-container";
const secondary = "workbench.view.extension.atlas-chat-secondary-container";
function create() {
  const h = { location: "left", reads: [], commands: [] };
  const { AtlasLayoutService } = load({
    workspace: { getConfiguration(section) {
      h.reads.push(section); return { get(key) { h.reads.push(key); if (h.readError) { throw h.readError; } return h.location; } };
    } },
    commands: { executeCommand(command, payload) { h.commands.push({ command, payload }); return h.execute ? h.execute(command, payload) : Promise.resolve(); } },
  });
  h.move = location => AtlasLayoutService.moveAtlasTo(location); return h;
}

describe("AtlasLayoutService", () => {
  for (const [workbench, target, destinationId] of [["left", "left", primary], ["left", "right", secondary], ["right", "right", primary], ["right", "left", secondary]]) {
    test(`moves ATLAS ${target} when the primary sidebar is ${workbench}`, async () => {
      const h = create(); h.location = workbench; await h.move(target);
      assert.deepEqual(h.reads, ["workbench", "sideBar.location"]);
      assert.deepEqual(h.commands, [{ command: "vscode.moveViews", payload: { viewIds: ["atlas-chat.view"], destinationId } }]);
    });
  }

  for (const setting of [undefined, null, "", "invalid"]) {
    test(`defaults the workbench sidebar to left when its setting is ${JSON.stringify(setting)}`, async () => {
      const h = create(); h.location = setting; await h.move("left"); assert.equal(h.commands[0].payload.destinationId, primary);
    });
  }

  test("reads the current workbench position for every move", async () => {
    const h = create(); await h.move("right"); h.location = "right"; await h.move("right");
    assert.deepEqual(h.commands.map(item => item.payload.destinationId), [secondary, primary]); assert.equal(h.reads.length, 4);
  });

  test("awaits completion of the move command", async () => {
    const h = create(); const operation = deferred(); h.execute = () => operation.promise;
    let finished = false; const move = h.move("left").then(() => { finished = true; });
    await Promise.resolve(); assert.equal(finished, false); operation.resolve(); await move; assert.equal(finished, true);
  });

  test("propagates command failures without trying another destination", async () => {
    const h = create(); const error = new Error("Move failed"); h.execute = () => Promise.reject(error);
    await assert.rejects(h.move("right"), candidate => candidate === error); assert.equal(h.commands.length, 1);
  });

  test("configuration read failures prevent executing a move", async () => {
    const h = create(); const error = new Error("Configuration unavailable"); h.readError = error;
    await assert.rejects(h.move("left"), candidate => candidate === error); assert.deepEqual(h.commands, []);
  });
});
