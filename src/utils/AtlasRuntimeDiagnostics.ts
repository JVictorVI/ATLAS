import { stripVTControlCharacters } from "node:util";
import { StringDecoder } from "node:string_decoder";

export class AtlasRuntimeDiagnostics {
  private output = "";
  private readonly decoder = new StringDecoder("utf8");

  public append(chunk: unknown): void {
    let text: string;
    if (Buffer.isBuffer(chunk) || chunk instanceof Uint8Array) {
      text = this.decoder.write(chunk);
    } else {
      const value = String(chunk);
      if (!value) { return; }
      text = this.decoder.end() + value;
    }
    const output = this.output + text;
    // Sanitize only after reassembly: escape sequences may span multiple chunks.
    this.output = this.sliceText(output, Math.max(0, output.length - 8192));
  }

  public failure(summary: string, detail = this.output): Error {
    const message = stripVTControlCharacters(detail).trim();
    const lines = message
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(
        (line) =>
          !/^(?:at |node:internal|Node\.js v)/.test(line) &&
          /\b(?:error|fatal|panic|failed|failure|not found|cannot|unable|bad option|permission denied|out of memory|ENOENT|EACCES|EADDRINUSE|ECONNREFUSED)\b/i.test(line),
      );
    const importantLines = this.sliceText(
      [...new Set(lines.reverse())].slice(0, 3).reverse().join("\n"),
      0,
      1800,
    );
    let hint = "";

    if (/GLIBC_[\d.]+[^\n]*not found/i.test(message)) {
      hint =
        " O VSIX Linux inclui um runtime próprio com GLIBC 2.39. Reinstale o pacote Linux completo; binários personalizados podem exigir um runtime mais recente.";
    } else if (/libgomp\.so[^\n]*(?:not found|cannot open)/i.test(message)) {
      hint =
        " O VSIX Linux inclui libgomp.so.1. Reinstale o pacote Linux completo para restaurar a biblioteca OpenMP.";
    } else if (
      /GLIBCXX_[\d.]+[^\n]*not found|libstdc\+\+\.so[^\n]*(?:not found|cannot open)/i.test(
        message,
      )
    ) {
      hint =
        " O VSIX Linux inclui libstdc++.so.6. Reinstale o pacote Linux completo para restaurar o runtime C++.";
    } else if (
      /lib(?:ssl|crypto)\.so\.3[^\n]*(?:not found|cannot open)/i.test(message)
    ) {
      hint =
        " O VSIX Linux inclui libssl.so.3 e libcrypto.so.3. Reinstale o pacote Linux completo para restaurar o OpenSSL 3.";
    } else if (/\b(?:EACCES|Permission denied)\b/i.test(message)) {
      hint =
        " Verifique as permissões do arquivo e da pasta de dados; o executável precisa de permissão de execução e o volume não pode estar montado com noexec.";
    }

    return new Error(
      `${stripVTControlCharacters(summary)}${importantLines ? ` Detalhes: ${importantLines}` : ""}${hint ? ` Correção:${hint}` : ""} Consulte Saída > ATLAS (comando ATLAS: Mostrar logs).`,
    );
  }

  private sliceText(text: string, start: number, end = text.length): string {
    if (start > 0 && (text.codePointAt(start - 1) ?? 0) > 0xffff) {
      start++;
    }
    if (end < text.length && (text.codePointAt(end - 1) ?? 0) > 0xffff) {
      end--;
    }
    return text.slice(start, end);
  }
}
