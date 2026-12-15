import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const { AtlasRuntimeDiagnostics } = (await loadTypeScript("src/utils/AtlasRuntimeDiagnostics.ts"))({});
const logPointer = " Consulte Saída > ATLAS (comando ATLAS: Mostrar logs).";
const diagnostic = detail => new AtlasRuntimeDiagnostics().failure("Runtime failed.", detail);

describe("AtlasRuntimeDiagnostics", () => {
  test("an empty diagnostic returns an Error with the supplied summary and output command", () => {
    const error = new AtlasRuntimeDiagnostics().failure("Runtime stopped.");
    assert.ok(error instanceof Error); assert.equal(error.message, `Runtime stopped.${logPointer}`);
  });

  test("appends strings and buffers literally across chunk boundaries", () => {
    const d = new AtlasRuntimeDiagnostics(); d.append(Buffer.from("Error: load")); d.append("ing failed"); d.append(Buffer.from(" for 模型 🧠\n"));
    assert.equal(d.failure("Stopped.").message, `Stopped. Detalhes: Error: loading failed for 模型 🧠${logPointer}`);
  });

  test("unknown nonbyte chunks are converted to strings without losing the following diagnostic", () => {
    const d = new AtlasRuntimeDiagnostics(); let conversions = 0;
    for (const value of [undefined, null, 42, Symbol("fixture")]) { d.append(value); d.append("\n"); }
    d.append({ toString() { conversions++; return "error: converted detail"; } });
    assert.equal(conversions, 1); assert.equal(d.failure("Stopped.").message, `Stopped. Detalhes: error: converted detail${logPointer}`);
  });

  test("UTF-8 buffer splits at every byte boundary retain accents and multibyte characters", () => {
    const text = "error: diretório 模型 🧠 indisponível"; const bytes = Buffer.from(text);
    for (let split = 0; split <= bytes.length; split++) {
      const d = new AtlasRuntimeDiagnostics(); d.append(bytes.subarray(0, split)); d.append(bytes.subarray(split));
      assert.equal(d.failure("Stopped.").message, `Stopped. Detalhes: ${text}${logPointer}`, `UTF-8 split ${split}`);
    }
  });

  test("byte-by-byte UTF-8 chunks retain characters across repeated reads of the diagnostic", () => {
    const d = new AtlasRuntimeDiagnostics(); const text = "error: 模型 🧠 indisponível";
    for (const byte of Buffer.from(text)) { d.append(Buffer.from([byte])); d.failure("Pending."); }
    assert.equal(d.failure("Stopped.").message, `Stopped. Detalhes: ${text}${logPointer}`);
  });

  test("Uint8Array views decode only their visible byte range", () => {
    const bytes = new Uint8Array(Buffer.from("ignored|error: 模型 🧠|ignored"));
    const start = Buffer.byteLength("ignored|"); const end = bytes.length - Buffer.byteLength("|ignored");
    const d = new AtlasRuntimeDiagnostics(); d.append(bytes.subarray(start, end));
    assert.equal(d.failure("Stopped.").message, `Stopped. Detalhes: error: 模型 🧠${logPointer}`);
  });

  test("empty string and byte chunks do not flush a partially decoded UTF-8 character", () => {
    const text = "error: 🧠"; const bytes = Buffer.from(text); const d = new AtlasRuntimeDiagnostics();
    d.append(bytes.subarray(0, bytes.length - 1)); d.append(""); d.append(Buffer.alloc(0)); d.append(bytes.subarray(bytes.length - 1));
    assert.equal(d.failure("Stopped.").message, `Stopped. Detalhes: ${text}${logPointer}`);
  });

  test("UTF-16 string chunks may split a surrogate pair without corrupting the reassembled text", () => {
    const text = "error: modelo 🧠 indisponível";
    for (let split = 0; split <= text.length; split++) {
      const d = new AtlasRuntimeDiagnostics(); d.append(text.slice(0, split)); d.append(text.slice(split));
      assert.equal(d.failure("Stopped.").message, `Stopped. Detalhes: ${text}${logPointer}`);
    }
  });

  test("removes complete ANSI styles and terminal links from explicit and accumulated output", () => {
    const text = "\u001b[31merror: \u001b]8;;https://example.test\u0007missing library\u001b]8;;\u0007\u001b[0m";
    const expected = `Stopped. Detalhes: error: missing library${logPointer}`;
    const d = new AtlasRuntimeDiagnostics(); d.append(text);
    assert.equal(d.failure("Stopped.").message, expected); assert.equal(d.failure("Stopped.", text).message, expected);
  });

  test("ANSI sequences split at every chunk boundary are removed after reassembly", () => {
    const text = "\u001b[31merror: missing runtime\u001b[0m\n";
    for (let split = 0; split <= text.length; split++) {
      const d = new AtlasRuntimeDiagnostics(); d.append(text.slice(0, split)); d.append(text.slice(split));
      assert.equal(d.failure("Stopped.").message, `Stopped. Detalhes: error: missing runtime${logPointer}`, `ANSI split ${split}`);
    }
  });

  test("also sanitizes terminal styles from the supplied summary", () => {
    assert.equal(new AtlasRuntimeDiagnostics().failure("\u001b[31mRuntime stopped.\u001b[0m").message, `Runtime stopped.${logPointer}`);
  });

  test("ignores progress, stack frames, Node internals and the Node version banner", () => {
    const detail = ["Starting runtime", "Error: primary startup failure", "    at errorHandler (file.js:1:2)", "node:internal/errors:123", "Node.js v24.7.0", "Listening on port 8000"].join("\r\n");
    assert.equal(diagnostic(detail).message, `Runtime failed. Detalhes: Error: primary startup failure${logPointer}`);
  });

  for (const line of ["ERROR: invalid model", "fatal: missing weights", "panic: loader", "load failed", "startup failure", "file not found", "cannot allocate", "unable to start", "bad option: --host", "permission denied", "out of memory", "spawn ENOENT", "spawn EACCES", "listen EADDRINUSE", "connect ECONNREFUSED"]) {
    test(`retains the relevant diagnostic line ${JSON.stringify(line)}`, () => {
      assert.ok(diagnostic(line).message.includes(`Detalhes: ${line}`));
    });
  }

  test("error-like substrings inside unrelated words are not selected as diagnostic lines", () => {
    const detail = "terror factor\nerrorless\nfailedness\nprefixECONNREFUSED\nEADDRINUSE_suffix";
    assert.equal(diagnostic(detail).message, `Runtime failed.${logPointer}`);
  });

  test("keeps only the three most recent relevant lines, in occurrence order", () => {
    assert.equal(diagnostic("error: one\nerror: two\nerror: three\nerror: four").message,
      `Runtime failed. Detalhes: error: two\nerror: three\nerror: four${logPointer}`);
  });

  test("deduplicates trimmed lines after normalizing CRLF and ANSI styles", () => {
    const detail = "  error: same  \r\n\u001b[31merror: same\u001b[0m\r\nerror: second\nerror: same";
    assert.equal(diagnostic(detail).message, `Runtime failed. Detalhes: error: second\nerror: same${logPointer}`);
  });

  test("a repeated latest failure is retained among the three most recent distinct diagnostics", () => {
    assert.equal(diagnostic("error: A\nerror: B\nerror: C\nerror: D\nerror: A").message,
      `Runtime failed. Detalhes: error: C\nerror: D\nerror: A${logPointer}`);
  });

  test("explicit detail overrides accumulated output, including an explicitly empty detail", () => {
    const d = new AtlasRuntimeDiagnostics(); d.append("error: old accumulated output");
    assert.equal(d.failure("Stopped.", "error: explicit detail").message, `Stopped. Detalhes: error: explicit detail${logPointer}`);
    assert.equal(d.failure("Stopped.", "").message, `Stopped.${logPointer}`);
    assert.ok(d.failure("Stopped.").message.includes("old accumulated output"));
  });

  test("reading a failure is repeatable, returns fresh errors and preserves state for later appends", () => {
    const d = new AtlasRuntimeDiagnostics(); d.append("error: first\n");
    const a = d.failure("Stopped."); const b = d.failure("Stopped."); assert.notEqual(a, b); assert.equal(a.message, b.message);
    a.message = "modified"; d.append("error: second");
    assert.equal(d.failure("Stopped.").message, `Stopped. Detalhes: error: first\nerror: second${logPointer}`);
  });

  test("separate diagnostic instances do not share buffered output", () => {
    const a = new AtlasRuntimeDiagnostics(); const b = new AtlasRuntimeDiagnostics(); a.append("error: private output");
    assert.equal(b.failure("Stopped.").message, `Stopped.${logPointer}`);
  });

  test("keeps exactly an 8192-character tail and drops expired diagnostics", () => {
    const d = new AtlasRuntimeDiagnostics(); const line = "error: boundary\n";
    d.append(line + "x".repeat(8192 - line.length)); assert.ok(d.failure("Stopped.").message.includes("error: boundary"));
    d.append("x"); assert.equal(d.failure("Stopped.").message, `Stopped.${logPointer}`);
    d.append("\nerror: current"); assert.ok(d.failure("Stopped.").message.includes("error: current"));
  });

  test("a correction hint disappears when its evidence is evicted from the output tail", () => {
    const d = new AtlasRuntimeDiagnostics(); d.append("libgomp.so.1: cannot open\n"); assert.match(d.failure("Stopped.").message, /OpenMP/);
    d.append("x".repeat(8192)); assert.equal(d.failure("Stopped.").message, `Stopped.${logPointer}`);
  });

  test("truncating the accumulated tail does not introduce an unpaired surrogate", () => {
    const d = new AtlasRuntimeDiagnostics(); d.append("x🧠error" + "!".repeat(8186));
    const message = d.failure("Stopped.").message; assert.equal(message.isWellFormed(), true); assert.match(message, /Detalhes: error/);
  });

  test("displayed details stay within 1800 characters without splitting Unicode pairs", () => {
    const message = diagnostic("error: " + "🧠".repeat(1500)).message;
    const detail = message.slice("Runtime failed. Detalhes: ".length, -logPointer.length);
    assert.ok(detail.length <= 1800); assert.ok(detail.length >= 1798); assert.equal(message.isWellFormed(), true);
  });

  for (const [detail, expected] of [
    ["version `GLIBC_2.39' not found", /runtime próprio com GLIBC 2\.39/],
    ["libgomp.so.1: cannot open shared object file", /libgomp\.so\.1.*OpenMP/],
    ["version `GLIBCXX_3.4.29' not found", /libstdc\+\+\.so\.6.*runtime C\+\+/],
    ["libstdc++.so.6: cannot open shared object file", /libstdc\+\+\.so\.6.*runtime C\+\+/],
    ["libssl.so.3: cannot open shared object file", /libssl\.so\.3.*libcrypto\.so\.3.*OpenSSL 3/],
    ["libcrypto.so.3: not found", /libssl\.so\.3.*libcrypto\.so\.3.*OpenSSL 3/],
    ["spawn EACCES", /permissões.*noexec/],
    ["Permission denied", /permissões.*noexec/],
  ]) {
    test(`provides the correction for ${JSON.stringify(detail)}`, () => {
      const message = diagnostic(detail).message; assert.match(message, expected); assert.match(message, /Correção:/); assert.ok(message.endsWith(logPointer));
    });
  }

  test("uses GLIBC before other applicable correction hints without emitting conflicting advice", () => {
    const message = diagnostic("spawn EACCES\nlibgomp.so.1: cannot open\nGLIBC_2.39 not found").message;
    const correction = message.split("Correção:")[1]; assert.match(correction, /GLIBC/); assert.doesNotMatch(correction, /OpenMP|noexec/);
  });

  test("a symbolic string containing EACCES as part of a larger token does not trigger a permissions hint", () => {
    assert.equal(diagnostic("Configuration EACCES_SUFFIX selected").message, `Runtime failed.${logPointer}`);
  });

  test("chooses correction hints from full evidence even when displayed detail is truncated", () => {
    const message = diagnostic("error: " + "x".repeat(3000) + "\nGLIBC_2.39 not found").message;
    assert.match(message, /Correção:.*runtime próprio com GLIBC/); assert.ok(message.length < 2300);
  });

  test("unknown libraries and successful version messages do not produce a correction hint", () => {
    assert.doesNotMatch(diagnostic("error: libunknown.so missing\nlibstdc++.so.6 loaded successfully\nGLIBC_2.39 available").message, /Correção:/);
  });
});
