import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULTS } from "./constants.ts";

test("探索用エージェントは Muse Glimmer 1.5 30B を既定で使う", () => {
  assert.equal(DEFAULTS.model, "muse-glimmer-1.5-30b-text:latest");
});
