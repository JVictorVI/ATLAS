import * as path from "node:path";
import JSZip from "jszip";
import { loadTypeScript } from "./load-typescript.mjs";

export const pdfModule = "pdf-parse/lib/pdf.js/v1.10.100/build/pdf.js";
const load = await loadTypeScript("src/services/AtlasExternalDocumentParser.ts", { mockImports: ["jszip", pdfModule] });
export const documentUri = name => ({ fsPath: path.resolve("fixture-documents", name) });
export const zipDocument = async files => {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(files)) { zip.file(name, content); }
  return zip.generateAsync({ type: "uint8array" });
};
export const collectSections = async iterator => { const sections = []; for await (const section of iterator) { sections.push(section); } return sections; };

export function createExternalDocumentParserEnvironment() {
  const h = { pdfCalls: [], pageRequests: [], destroyed: 0, zipCalls: 0, pages: [] };
  h.makePage = (items = []) => ({
    items: items.map(([str, y = 700]) => ({ str, transform: [1, 0, 0, 1, 0, y] })), cleanups: 0, textCalls: [],
    getTextContent(options) { this.textCalls.push(options); return h.readText(this); },
    cleanup() { this.cleanups++; },
  });
  h.readText = async page => ({ items: page.items });
  h.pages = [h.makePage([["Atlas PDF"]])];
  h.getPage = async number => h.pages[number - 1];
  h.pdfDocument = { get numPages() { return h.pages.length; }, getPage: number => { h.pageRequests.push(number); return h.getPage(number); } };
  h.loadPdf = () => Promise.resolve(h.pdfDocument);
  h.loading = { get promise() { return h.loadPdf(); }, async destroy() { h.destroyed++; await h.onDestroy?.(); } };
  h.pdf = { disableWorker: false, getDocument(bytes) { h.pdfCalls.push(bytes); return h.loading; } };
  h.loadZip = bytes => JSZip.loadAsync(bytes);
  const runtime = { loadAsync: bytes => { h.zipCalls++; return h.loadZip(bytes); } };
  const { AtlasExternalDocumentParser } = load({}, { imports: { jszip: runtime, [pdfModule]: h.pdf } });
  h.Parser = AtlasExternalDocumentParser;
  h.parser = new AtlasExternalDocumentParser();
  h.parse = (name, content, signal) => h.parser.parse(documentUri(name), typeof content === "string" ? Buffer.from(content) : content, signal);
  h.sections = (name, bytes = new Uint8Array([1]), signal) => h.parser.parseSections(documentUri(name), bytes, signal);
  return h;
}

export function minimalPdf() {
  const stream = "BT /F1 12 Tf 72 720 Td (Atlas parser fixture) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let data = "%PDF-1.4\n";
  const offsets = [0];
  for (const [index, object] of objects.entries()) { offsets.push(Buffer.byteLength(data)); data += `${index + 1} 0 obj\n${object}\nendobj\n`; }
  const xref = Buffer.byteLength(data);
  data += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(data));
}
