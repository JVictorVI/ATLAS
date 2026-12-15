import type { AtlasCodeContextSegment } from "../interfaces/AtlasEditorTypes";

export const omittedCodeMarker =
  "/* ... conteúdo omitido pelo perfil de contexto ... */";

export function addCodeLineNumbers(code: string, firstLine = 1): string {
  validateFirstLine(firstLine);
  const lines = code.split(/\r\n|\r|\n/);
  const width = String(firstLine + lines.length - 1).length;

  return lines
    .map(
      (line, index) => `${String(firstLine + index).padStart(width, " ")} | ${line}`,
    )
    .join("\n");
}

export function truncateCodeContext(
  code: string,
  maxCharacters: number,
  firstLine = 1,
): { code: string; segments: AtlasCodeContextSegment[] } {
  validateFirstLine(firstLine);
  if (!Number.isSafeInteger(maxCharacters) || maxCharacters < 0) {
    throw new Error("O limite de caracteres deve ser um inteiro não negativo.");
  }
  if (code.length <= maxCharacters) {
    return { code, segments: [{ code, startLine: firstLine }] };
  }

  const marker = `\n\n${omittedCodeMarker}\n\n`;
  const available = Math.max(0, maxCharacters - marker.length);

  if (available <= 0) {
    const end = splitsCharacterPair(code, maxCharacters) ? maxCharacters - 1 : maxCharacters;
    const content = code.slice(0, end);
    return { code: content, segments: [{ code: content, startLine: firstLine }] };
  }

  let headEnd = Math.ceil(available * 0.65);
  let tailStart = code.length - (available - headEnd);

  // Preserve CRLF and UTF-16 surrogate pairs at both excerpt boundaries.
  if (splitsCharacterPair(code, headEnd)) {
    headEnd -= 1;
  }
  if (splitsCharacterPair(code, tailStart)) {
    tailStart += 1;
  }

  const segments: AtlasCodeContextSegment[] = [
    { code: code.slice(0, headEnd), startLine: firstLine },
  ];
  if (tailStart < code.length) {
    segments.push({
      code: code.slice(tailStart),
      startLine:
        firstLine + (code.slice(0, tailStart).match(/\r\n|\r|\n/g)?.length ?? 0),
    });
  }

  return {
    code: segments.map((segment) => segment.code).join(marker),
    segments,
  };
}

function validateFirstLine(firstLine: number): void {
  if (!Number.isSafeInteger(firstLine) || firstLine < 1) {
    throw new Error("A linha inicial deve ser um inteiro positivo válido.");
  }
}

function splitsCharacterPair(code: string, index: number): boolean {
  const previous = code.charCodeAt(index - 1);
  const next = code.charCodeAt(index);
  return (previous === 13 && next === 10) ||
    (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff);
}
