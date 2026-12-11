import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export function createStorageEnvironment(t) {
  const temporaryRoot = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(temporaryRoot, "atlas-storage-test-"));
  t.after(() => {
    const resolved = fs.realpathSync(root);
    if (path.dirname(resolved) !== temporaryRoot || !path.basename(resolved).startsWith("atlas-storage-test-")) {
      throw new Error("Unexpected test cleanup path");
    }
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  const storage = path.join(root, "storage");
  const extension = path.join(root, "extension");
  const context = { globalStorageUri: { fsPath: storage }, extensionPath: extension };
  return {
    root, storage, extension, context,
    write(relative, content) {
      const target = path.resolve(root, relative);
      if (!target.startsWith(root + path.sep)) { throw new Error("Fixture path is outside the test directory"); }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, "utf8");
      return target;
    },
    read(relative) { return fs.readFileSync(path.join(root, relative), "utf8"); },
  };
}
