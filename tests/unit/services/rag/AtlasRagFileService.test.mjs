import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createRagEnvironment } from "../../../helpers/rag-environment.mjs";
import { loadTypeScript } from "../../../helpers/load-typescript.mjs";

const load = await loadTypeScript("src/services/rag/AtlasRagFileService.ts");
const create = h => new (load(h.vscode).AtlasRagFileService)(h.deps.configManager);

describe("AtlasRagFileService", () => {
  test("scan combines gitignore, configured exclusions and generated dependency filters", async t => {
    const h = createRagEnvironment(t);
    const files = create(h);
    h.put(".gitignore", "# ignored\nsecret/\n*.generated.ts\n");
    h.put("secret/hidden.ts", "secret");
    h.put("src/main.generated.ts", "generated");
    h.put("src/main.ts", "visible");
    h.put("package-lock.json", "lockfile");
    h.put("README.md", "documentation");
    assert.deepEqual((await files.scanFolder(h.root)).map(uri => h.vscode.workspace.asRelativePath(uri)).sort(), ["README.md", "src/main.ts"]);
    h.config.rag.respectGitIgnore = false;
    assert.equal((await files.scanFolder(h.root)).length, 4);
  });

  test("empty, binary and oversized sources are skipped without producing embeddings", async t => {
    const h = createRagEnvironment(t);
    const files = create(h);
    for (const text of ["", " \n\t", Buffer.from([1, 0, 2])]) {
      assert.equal(await files.prepareSource(h.root, "p1", h.put("empty.ts", text)), null);
    }
    h.config.rag.maxFileSizeBytes = 3;
    assert.equal(await files.prepareSource(h.root, "p1", h.put("large.ts", "too large")), null);
  });

  test("chunks retain CRLF-normalized line ranges, edge indentation and deterministic identities", async t => {
    const h = createRagEnvironment(t);
    const files = create(h);
    h.config.rag.chunkSize = 300;
    h.config.rag.chunkOverlap = 100;
    const lines = Array.from({ length: 40 }, (_, index) => `  const value${index} = ${index};`);
    const uri = h.put("src/large.ts", lines.join("\r\n"));
    const first = await files.prepareSource(h.root, "p1", uri);
    const again = await files.prepareSource(h.root, "p1", uri);
    assert.ok(first.chunks.length > 1);
    assert.deepEqual(first.source.chunkIds, again.source.chunkIds);
    for (const chunk of first.chunks) {
      assert.equal(chunk.content.split("\n\n")[1], lines.slice(chunk.startLine - 1, chunk.endLine).join("\n"));
      assert.equal(chunk.sourceType, "code");
      assert.equal(chunk.language, "typescript");
    }
    assert.equal(first.chunks.at(-1).endLine, lines.length);
  });

  test("pre-aborted scans do not read gitignore or enumerate files", async t => {
    const h = createRagEnvironment(t);
    const files = create(h);
    h.vscode.workspace.findFiles = async () => { throw new Error("Must not enumerate"); };
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(files.scanFolder(h.root, controller.signal), { name: "AbortError" });
  });
});
