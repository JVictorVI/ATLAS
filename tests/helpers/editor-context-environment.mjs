import * as path from "node:path";
import { loadTypeScript } from "./load-typescript.mjs";

const load = await loadTypeScript("src/providers/AtlasEditorContextService.ts");

export function createEditorContextEnvironment(initialText = "first\nsecond\nthird") {
  let text = initialText;
  const reads = [];
  const starts = () => [0, ...[...text.matchAll(/\r\n|\r|\n/g)].map(match => match.index + match[0].length)];
  const offset = position => starts()[position.line] + position.character;
  const document = {
    fileName: path.resolve("fixture-workspace/nested/código.ts"), languageId: "typescript", version: 1,
    get lineCount() { return starts().length; },
    getText(range) {
      reads.push(range);
      return range ? text.slice(offset(range.start), offset(range.end)) : text;
    },
    setText(value) { text = value; this.version++; },
  };
  const editor = { document };
  const setSelection = (anchorLine, anchorCharacter, activeLine, activeCharacter) => {
    const anchor = { line: anchorLine, character: anchorCharacter };
    const active = { line: activeLine, character: activeCharacter };
    const forward = anchorLine < activeLine || anchorLine === activeLine && anchorCharacter <= activeCharacter;
    // VS Code Selection.start/end are ordered even when the user selects backwards.
    editor.selection = { anchor, active, start: forward ? anchor : active, end: forward ? active : anchor, isEmpty: anchorLine === activeLine && anchorCharacter === activeCharacter };
  };
  setSelection(0, 0, 0, 0);
  const vscode = { window: { activeTextEditor: editor } };
  const { AtlasEditorContextService } = load(vscode);
  return { service: new AtlasEditorContextService(), document, editor, vscode, reads, setSelection };
}
