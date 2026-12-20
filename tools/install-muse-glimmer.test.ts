import assert from "node:assert/strict";
import test from "node:test";
import { textOnlyModelfile } from "./install-muse-glimmer.ts";

test("Ollamaのモデル定義から画像projectorを除き、言語モデルだけを参照する", () => {
  const source = `# generated\nFROM /models/language.gguf\nFROM /models/projector.gguf\nTEMPLATE {{ .Prompt }}\n`;
  assert.equal(textOnlyModelfile(source), "FROM /models/language.gguf\n");
});

test("言語モデルが見つからない定義を拒否する", () => {
  assert.throws(() => textOnlyModelfile("TEMPLATE {{ .Prompt }}\n"), /FROM/);
});
