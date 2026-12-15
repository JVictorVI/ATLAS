import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { loadTypeScript } from "../../helpers/load-typescript.mjs";

const { inferParameterCountFromFileName: infer } = (await loadTypeScript("src/utils/ModelParameterCount.ts"))({});

describe("ModelParameterCount", () => {
  for (const [name, expected] of [
    ["Llama-3.1-8B-Instruct-Q4_K_M.gguf", "8B"], ["SmolLM2-135M-Q8_0.gguf", "135M"], ["model-1T.gguf", "1T"],
    ["model-1.50b.gguf", "1.5B"], ["model-0,5-billion.gguf", "0.5B"], ["model-007.000_B.gguf", "7B"],
    ["model-8-B.gguf", "8B"], ["model 350 MILLIONS.gguf", "350M"],
  ]) {
    test(`extracts ${expected} from ${name}`, () => { assert.equal(infer(name), expected); });
  }

  for (const [unit, expected] of [["m", "M"], ["million", "M"], ["millions", "M"], ["b", "B"], ["billion", "B"], ["billions", "B"], ["t", "T"], ["trillion", "T"], ["trillions", "T"]]) {
    test(`normalizes parameter unit ${unit} case-insensitively to ${expected}`, () => {
      assert.equal(infer(`model-2.50 ${unit}.gguf`), `2.5${expected}`);
      assert.equal(infer(`MODEL-2.50 ${unit.toUpperCase()}.GGUF`), `2.5${expected}`);
    });
  }

  for (const [name, expected] of [
    ["Mixtral-8x7B-Q4_K_M.gguf", "8x7B"], ["model-8 × 7 billion.gguf", "8x7B"],
    ["model-04,0X00,5T.gguf", "4x0.5T"], ["model-4x350M.gguf", "4x350M"],
  ]) {
    test(`retains the mixture-of-experts factors in ${name}`, () => { assert.equal(infer(name), expected); });
  }

  test("prefers a mixture expression even when another scalar parameter count appears first", () => {
    assert.equal(infer("model-7B-8x2B-Q4.gguf"), "8x2B");
  });

  test("normalizes compatibility Unicode digits, units and multiplication symbols", () => {
    assert.equal(infer("ｍｏｄｅｌ－８Ｂ.gguf"), "8B");
    assert.equal(infer("ｍｏｄｅｌ－１２ｘ１．５Ｂ.gguf"), "12x1.5B");
    assert.equal(infer("model-8×7B.gguf"), "8x7B");
  });

  test("uses the first scalar count when the filename contains no mixture expression", () => {
    assert.equal(infer("model-7B-related-to-13B.gguf"), "7B");
  });

  for (const name of ["", "model.gguf", "model-123.gguf", "model-Q4_K_M.gguf", "model-Q8_0.gguf", "model-8bit.gguf", "model-350MB.gguf", "model-350MiB.gguf", "model-7Billionaire.gguf", "model-B8.gguf", "model-M135.gguf", "billions.gguf"]) {
    test(`returns unidentified for a name without a supported parameter count (${JSON.stringify(name)})`, () => {
      assert.equal(infer(name), "Não identificado");
    });
  }

  test("keeps repeated calls independent and does not retain a previous filename's count", () => {
    assert.equal(infer("first-8B.gguf"), "8B"); assert.equal(infer("unknown.gguf"), "Não identificado");
    assert.equal(infer("first-8B.gguf"), "8B"); assert.equal(infer("other-135M.gguf"), "135M");
  });

  test("preserves integer precision beyond JavaScript's safe numeric range", () => {
    assert.equal(infer("model-9007199254740993B.gguf"), "9007199254740993B");
    assert.equal(infer("model-0009007199254740993M.gguf"), "9007199254740993M");
  });

  test("normalizes long decimal counts without rounding away significant digits", () => {
    assert.equal(infer("model-0001,123456789012345678900B.gguf"), "1.1234567890123456789B");
    assert.equal(infer("model-0000.00000000000000000000100T.gguf"), "0.000000000000000000001T");
  });

  test("normalizes mixture factors without floating-point rounding or scientific notation", () => {
    assert.equal(infer("model-0008x1.123456789012345678900B.gguf"), "8x1.1234567890123456789B");
    assert.equal(infer("model-1000000000000000000000M.gguf"), "1000000000000000000000M");
  });

  test("normalizing an all-zero token retains one integer digit", () => {
    assert.equal(infer("model-000.000B.gguf"), "0B"); assert.equal(infer("model-0000M.gguf"), "0M");
  });

  test("very long count tokens remain literal digit labels without numeric overflow", () => {
    const digits = "1234567890".repeat(40);
    assert.equal(infer(`model-${digits}B.gguf`), `${digits}B`);
  });
});
