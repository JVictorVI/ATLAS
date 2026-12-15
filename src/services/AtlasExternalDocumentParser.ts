import * as path from "path";
import * as vscode from "vscode";
import JSZip = require("jszip");

type PdfPage = {
  getTextContent(options: {
    normalizeWhitespace: boolean;
    disableCombineTextItems: boolean;
  }): Promise<{
    items: Array<{ str: string; transform: number[] }>;
  }>;
  cleanup(): void;
};

type PdfRuntime = {
  disableWorker: boolean;
  getDocument(bytes: Uint8Array): {
    promise: Promise<{
      numPages: number;
      getPage(page: number): Promise<PdfPage>;
    }>;
    destroy(): Promise<void>;
  };
};

export interface AtlasParsedExternalDocument {
  displayName: string;
  fileType: string;
  language: string;
  content: string;
}

export class AtlasExternalDocumentParser {
  private static readonly textExtensions = new Set([
    ".txt",
    ".md",
    ".markdown",
    ".rst",
    ".adoc",
    ".csv",
    ".tsv",
    ".json",
    ".jsonc",
    ".yaml",
    ".yml",
    ".xml",
    ".html",
    ".htm",
    ".log",
  ]);

  private static readonly officeExtensions = new Set([
    ".docx",
    ".pptx",
    ".xlsx",
  ]);

  public static readonly supportedExtensions = new Set([
    ".pdf",
    ...AtlasExternalDocumentParser.officeExtensions,
    ...AtlasExternalDocumentParser.textExtensions,
  ]);

  public static getSupportedExtensions(): string[] {
    return Array.from(AtlasExternalDocumentParser.supportedExtensions).sort();
  }

  public canParse(uri: vscode.Uri): boolean {
    return AtlasExternalDocumentParser.supportedExtensions.has(
      path.extname(uri.fsPath).toLowerCase(),
    );
  }

  public async parse(
    uri: vscode.Uri,
    bytes: Uint8Array,
    signal?: AbortSignal,
  ): Promise<AtlasParsedExternalDocument> {
    this.throwIfAborted(signal);
    const extension = path.extname(uri.fsPath).toLowerCase();
    const displayName = path.basename(uri.fsPath);
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let content = "";

    if (extension === ".pdf") {
      const parts: string[] = [];
      for await (const section of this.parseSections(uri, bytes, signal)) {
        parts.push(section.content);
      }
      content = parts.join("\n\n");
    } else if (extension === ".docx") {
      content = await this.extractDocxText(buffer, signal);
    } else if (extension === ".pptx") {
      content = await this.extractPptxText(buffer, signal);
    } else if (extension === ".xlsx") {
      content = await this.extractXlsxText(buffer, signal);
    } else if (AtlasExternalDocumentParser.textExtensions.has(extension)) {
      content = this.extractPlainText(buffer, extension);
    } else {
      throw new Error(`Tipo de arquivo nao suportado: ${extension || "sem extensao"}.`);
    }

    this.throwIfAborted(signal);
    const normalized = this.normalizeContent(content);

    if (!normalized) {
      throw new Error("Nenhum texto extraivel foi encontrado no arquivo.");
    }

    return {
      displayName,
      fileType: this.getFileType(extension),
      language: this.getLanguage(extension),
      content: normalized,
    };
  }

  public async *parseSections(
    uri: vscode.Uri,
    bytes: Uint8Array,
    signal?: AbortSignal,
  ): AsyncGenerator<AtlasParsedExternalDocument> {
    this.throwIfAborted(signal);
    if (path.extname(uri.fsPath).toLowerCase() !== ".pdf") {
      const parsed = await this.parse(uri, bytes, signal);
      this.throwIfAborted(signal);
      yield parsed;
      return;
    }

    const pdf = require("pdf-parse/lib/pdf.js/v1.10.100/build/pdf.js") as PdfRuntime;
    pdf.disableWorker = true;
    const loading = pdf.getDocument(bytes);
    let onAbort!: () => void;
    const cancellation = new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(this.createAbortError());
    });
    const wait = <T>(pending: Promise<T>): Promise<T> =>
      signal ? Promise.race([pending, cancellation]) : pending;
    signal?.addEventListener("abort", onAbort, { once: true });
    let hasText = false;
    try {
      this.throwIfAborted(signal);
      const document = await wait(loading.promise);
      for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
        this.throwIfAborted(signal);
        const page = await wait(document.getPage(pageNumber));
        let content: string;
        try {
          content = this.normalizeContent(await wait(this.extractPdfPageText(page)));
        } finally {
          page.cleanup();
        }
        await new Promise<void>((resolve) => setImmediate(resolve));
        this.throwIfAborted(signal);
        if (content) {
          hasText = true;
          yield {
            displayName: path.basename(uri.fsPath),
            fileType: "PDF",
            language: "pdf",
            content,
          };
        }
      }
      this.throwIfAborted(signal);
      if (!hasText) {
        throw new Error("Nenhum texto extraivel foi encontrado no arquivo.");
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
      await loading.destroy();
    }
  }

  private async extractPdfPageText(page: PdfPage): Promise<string> {
    const text = await page.getTextContent({
      normalizeWhitespace: false,
      disableCombineTextItems: false,
    });
    const parts: string[] = [];
    let lastY: number | undefined;
    for (const item of text.items) {
      if (lastY !== undefined && lastY !== item.transform[5]) {
        parts.push("\n");
      }
      parts.push(item.str);
      lastY = item.transform[5];
    }
    return parts.join("");
  }

  private throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) {
      throw this.createAbortError();
    }
  }

  private createAbortError(): Error {
    const error = new Error("Extração do documento cancelada.");
    error.name = "AbortError";
    return error;
  }

  private async extractDocxText(buffer: Buffer, signal?: AbortSignal): Promise<string> {
    const zip = await JSZip.loadAsync(buffer);
    this.throwIfAborted(signal);
    const entries = Object.keys(zip.files)
      .filter((entry) =>
        /^word\/(document|footnotes|endnotes|comments|header\d+|footer\d+)\.xml$/i.test(
          entry,
        ),
      )
      .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
    const parts: string[] = [];

    for (const entry of entries) {
      this.throwIfAborted(signal);
      const file = zip.file(entry);

      if (!file) {
        continue;
      }

      const xml = await file.async("string");
      this.throwIfAborted(signal);
      const text = this.extractParagraphText(xml);

      if (text) {
        parts.push(text);
      }
    }

    return parts.join("\n\n");
  }

  private async extractPptxText(buffer: Buffer, signal?: AbortSignal): Promise<string> {
    const zip = await JSZip.loadAsync(buffer);
    this.throwIfAborted(signal);
    const slides = Object.keys(zip.files)
      .filter((entry) => /^ppt\/slides\/slide\d+\.xml$/i.test(entry))
      .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
    const parts: string[] = [];

    for (let index = 0; index < slides.length; index += 1) {
      this.throwIfAborted(signal);
      const file = zip.file(slides[index]);

      if (!file) {
        continue;
      }

      const xml = await file.async("string");
      this.throwIfAborted(signal);
      const text = this.extractParagraphText(xml);

      if (text) {
        parts.push(`Slide ${index + 1}\n${text}`);
      }
    }

    return parts.join("\n\n");
  }

  private async extractXlsxText(buffer: Buffer, signal?: AbortSignal): Promise<string> {
    const zip = await JSZip.loadAsync(buffer);
    this.throwIfAborted(signal);
    const sharedStrings = await this.extractSharedStrings(zip);
    this.throwIfAborted(signal);
    const sheets = Object.keys(zip.files)
      .filter((entry) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(entry))
      .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }));
    const parts: string[] = [];

    for (let index = 0; index < sheets.length; index += 1) {
      this.throwIfAborted(signal);
      const file = zip.file(sheets[index]);

      if (!file) {
        continue;
      }

      const xml = await file.async("string");
      this.throwIfAborted(signal);
      const text = this.extractSheetText(xml, sharedStrings);

      if (text) {
        parts.push(`Planilha ${index + 1}\n${text}`);
      }
    }

    return parts.join("\n\n");
  }

  private extractPlainText(buffer: Buffer, extension: string): string {
    const raw = this.decodeBuffer(buffer);

    if (extension === ".html" || extension === ".htm") {
      return this.extractHtmlText(raw);
    }

    if (extension === ".json") {
      try {
        return JSON.stringify(JSON.parse(raw), null, 2);
      } catch {
        return raw;
      }
    }

    return raw;
  }

  private extractParagraphText(xml: string): string {
    return xml
      .replace(/<(?:w|a):tab\b[^>]*\/>/gi, "<w:t>\t</w:t>")
      .replace(/<(?:w|a):(?:br|cr)\b[^>]*\/>/gi, "<w:t>\n</w:t>")
      .split(/<\/(?:w|a):p>/gi)
      .map((paragraph) => this.extractXmlTextNodes(paragraph).join("").trim())
      .filter(Boolean)
      .join("\n");
  }

  private async extractSharedStrings(zip: JSZip): Promise<string[]> {
    const file = zip.file("xl/sharedStrings.xml");

    if (!file) {
      return [];
    }

    const xml = await file.async("string");

    return Array.from(xml.matchAll(/<si\b[\s\S]*?<\/si>/gi)).map((match) =>
      this.extractXmlTextNodes(match[0]).join(""),
    );
  }

  private extractSheetText(xml: string, sharedStrings: string[]): string {
    const rows = Array.from(xml.matchAll(/<row\b[^>]*>[\s\S]*?<\/row>/gi));

    return rows
      .map((rowMatch) => {
        const cells: string[] = [];
        for (const match of rowMatch[0].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gi)) {
          const reference = this.getXmlAttribute(match[1], "r");
          const letters = /^([a-z]+)\d+$/i.exec(reference)?.[1];
          let column = cells.length;
          if (letters) {
            column = 0;
            for (const letter of letters.toUpperCase()) {
              column = column * 26 + letter.charCodeAt(0) - 64;
              if (column > 16_384) { break; }
            }
            column--;
          }
          if (column < 0 || column >= 16_384) { continue; }
          while (cells.length <= column) { cells.push(""); }
          cells[column] = this.extractCellValue(match[1], match[2] ?? "", sharedStrings);
        }
        return cells.join("\t").replace(/\t+$/g, "");
      })
      .filter(Boolean)
      .join("\n");
  }

  private extractCellValue(
    attributes: string,
    body: string,
    sharedStrings: string[],
  ): string {
    const type = this.getXmlAttribute(attributes, "t");

    if (type === "s") {
      const value = this.extractXmlNodeValue(body, "v");
      const index = /^\d+$/.test(value) ? Number(value) : Number.NaN;
      return Number.isSafeInteger(index) ? sharedStrings[index] ?? "" : "";
    }

    if (type === "inlineStr") {
      return this.extractXmlTextNodes(body).join("");
    }

    return this.extractXmlNodeValue(body, "v");
  }

  private extractXmlTextNodes(xml: string): string[] {
    return Array.from(
      xml.matchAll(/<(?:[\w-]+:)?t\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?t>/gi),
    ).map((match) => this.decodeXmlEntities(match[1]));
  }

  private extractXmlNodeValue(xml: string, localName: string): string {
    const escapedName = localName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = new RegExp(
      `<(?:[\\w-]+:)?${escapedName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w-]+:)?${escapedName}>`,
      "i",
    ).exec(xml);

    return match ? this.decodeXmlEntities(match[1]).trim() : "";
  }

  private extractHtmlText(raw: string): string {
    return this.decodeXmlEntities(
      raw
        .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
        .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<\/(p|div|section|article|li|h[1-6]|tr)>/gi, "\n")
        .replace(/<[^>]+>/g, " "),
    );
  }

  private getXmlAttribute(attributes: string, name: string): string {
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = new RegExp(`(?:^|\\s)${escapedName}\\s*=\\s*(['"])([\\s\\S]*?)\\1`, "i").exec(attributes);
    return match ? this.decodeXmlEntities(match[2]) : "";
  }

  private decodeBuffer(buffer: Buffer): string {
    if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
      return buffer.subarray(2).toString("utf16le");
    }
    if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
      return new TextDecoder("utf-16be").decode(buffer.subarray(2));
    }

    if (this.looksLikeUtf16Le(buffer)) {
      return buffer.toString("utf16le");
    }

    return buffer.toString("utf8").replace(/^\uFEFF/, "");
  }

  private looksLikeUtf16Le(buffer: Buffer): boolean {
    if (buffer.length < 12) {
      return false;
    }

    let zeroCount = 0;
    const inspected = Math.min(buffer.length, 200);

    for (let index = 1; index < inspected; index += 2) {
      if (buffer[index] === 0) {
        zeroCount += 1;
      }
    }

    return zeroCount / Math.floor(inspected / 2) > 0.6;
  }

  private decodeXmlEntities(value: string): string {
    const named: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };
    return value.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[0-9a-f]+);/gi, (entity, code: string) => {
      if (!code.startsWith("#")) { return named[code.toLowerCase()]; }
      const point = /^#x/i.test(code) ? Number.parseInt(code.slice(2), 16) : Number(code.slice(1));
      return Number.isSafeInteger(point) && point >= 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
        ? String.fromCodePoint(point)
        : entity;
    });
  }

  private normalizeContent(content: string): string {
    return content
      .replace(/\u0000/g, "")
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((line) => line.replace(/[ \t]+$/g, ""))
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  private getFileType(extension: string): string {
    const labels: Record<string, string> = {
      ".pdf": "PDF",
      ".docx": "DOCX",
      ".pptx": "PPTX",
      ".xlsx": "XLSX",
      ".md": "Markdown",
      ".markdown": "Markdown",
      ".csv": "CSV",
      ".tsv": "TSV",
      ".json": "JSON",
      ".jsonc": "JSONC",
      ".yaml": "YAML",
      ".yml": "YAML",
      ".html": "HTML",
      ".htm": "HTML",
      ".xml": "XML",
      ".txt": "Texto",
      ".rst": "reStructuredText",
      ".adoc": "AsciiDoc",
      ".log": "Log",
    };

    return labels[extension] ?? extension.replace(/^\./, "").toUpperCase();
  }

  private getLanguage(extension: string): string {
    const languages: Record<string, string> = {
      ".pdf": "pdf",
      ".docx": "docx",
      ".pptx": "pptx",
      ".xlsx": "xlsx",
      ".md": "markdown",
      ".markdown": "markdown",
      ".csv": "csv",
      ".tsv": "tsv",
      ".json": "json",
      ".jsonc": "jsonc",
      ".yaml": "yaml",
      ".yml": "yaml",
      ".html": "html",
      ".htm": "html",
      ".xml": "xml",
      ".txt": "text",
      ".rst": "rst",
      ".adoc": "asciidoc",
      ".log": "log",
    };

    return languages[extension] ?? "document";
  }
}
