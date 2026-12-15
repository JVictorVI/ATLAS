export function* chunkExternalDocument(
  content: string,
  configuredSize: number,
  configuredOverlap: number,
  firstLine: number,
): Generator<{ content: string; startLine: number; endLine: number }> {
  if (!Number.isFinite(configuredSize)) {
    throw new Error("O tamanho do trecho deve ser um número finito válido.");
  }
  if (!Number.isFinite(configuredOverlap)) {
    throw new Error("A sobreposição deve ser um número finito válido.");
  }
  if (!Number.isSafeInteger(firstLine) || firstLine < 1) {
    throw new Error("A linha inicial deve ser um inteiro positivo válido.");
  }
  const size = Math.max(300, Math.floor(configuredSize));
  const overlap = Math.max(
    0,
    Math.min(Math.floor(configuredOverlap), Math.floor(size / 2)),
  );
  let start = 0;
  let line = firstLine;

  while (start < content.length) {
    let end = Math.min(start + size, content.length);
    if (end < content.length) {
      const newline = Math.max(content.lastIndexOf("\n", end - 1), content.lastIndexOf("\r", end - 1));
      if (newline > start) {
        end = newline + 1;
      }
    }
    if (splitsCharacterPair(content, end)) {
      end--;
    }
    const raw = content.slice(start, end);
    const text = raw.trim();
    const leading = raw.length - raw.trimStart().length;
    const startLine = line + countNewlines(raw, 0, leading);
    if (text) {
      yield {
        content: text,
        startLine,
        endLine: startLine + countNewlines(text, 0, text.length),
      };
    }
    if (end === content.length) {
      break;
    }
    let next = Math.max(
      start + 1,
      end - Math.min(overlap, Math.floor((end - start) / 2)),
    );
    if (splitsCharacterPair(content, next)) {
      next++;
    }
    line += countNewlines(content, start, next);
    start = next;
  }
}

function countNewlines(content: string, start: number, end: number): number {
  let count = 0;
  for (let index = start; index < end; index += 1) {
    if (content[index] === "\r") {
      count++;
      if (content[index + 1] === "\n") { index++; }
    } else if (content[index] === "\n") {
      count += 1;
    }
  }
  return count;
}

function splitsCharacterPair(content: string, index: number): boolean {
  const previous = content.charCodeAt(index - 1);
  const next = content.charCodeAt(index);
  return (previous === 13 && next === 10) ||
    (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff);
}
