import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const MODEL_SOURCE = "hf.co/meta-models/Muse-Glimmer-1.5-30B-GGUF";
export const MODEL_NAME = "muse-glimmer-1.5-30b-text:latest";

export const textOnlyModelfile = (source: string): string => {
  const languageModel = source.split("\n").find((line) => line.startsWith("FROM "));
  if (!languageModel) throw new Error("Ollamaのモデル定義にFROMがありません");
  return `${languageModel}\n`;
};

if (import.meta.main) {
  execFileSync("ollama", ["pull", MODEL_SOURCE], { stdio: "inherit" });
  const source = execFileSync("ollama", ["show", "--modelfile", MODEL_SOURCE], { encoding: "utf8" });
  const dir = mkdtempSync(join(tmpdir(), "attack-muse-"));
  const path = join(dir, "Modelfile");
  try {
    writeFileSync(path, textOnlyModelfile(source));
    execFileSync("ollama", ["create", MODEL_NAME, "-f", path], { stdio: "inherit" });
  } finally {
    rmSync(dir, { recursive: true });
  }
}
