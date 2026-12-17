import { describe, expect, it } from "vitest";
import {
  langdockCheckRpc,
  langdockErrorCodeSchema,
  langdockErrorText,
  langdockSaveRpc,
} from "../shared/langdock";

const acceptsCheck = (credential: unknown) => langdockCheckRpc.input.safeParse({ credential }).success;
const acceptsModel = (model: string) =>
  langdockSaveRpc.input.safeParse({ credential: { source: "stored" }, model, smallModel: "small" }).success;

describe("Langdock contracts", () => {
  it("accepts a new key with a region and a stored key", () => {
    expect(acceptsCheck({ source: "new", key: "sk-aB9._~+/=-", region: "eu" })).toBe(true);
    expect(acceptsCheck({ source: "new", key: "x".repeat(2048), region: "us" })).toBe(true);
    expect(acceptsCheck({ source: "stored" })).toBe(true);
  });

  it("refuses keys that could be something else", () => {
    for (const key of ["", "a b", "a\nb", "ab\n", "ä", "x".repeat(2049), 1, null]) {
      expect(acceptsCheck({ source: "new", key, region: "eu" })).toBe(false);
    }
    expect(acceptsCheck({ source: "stored", key: "x" })).toBe(false);
  });

  it("refuses model ids that look like options", () => {
    for (const model of ["--base-url", "-x", "", "a b", "a;b", "a\n", "claude-sonnet-4-5@20250929", "x".repeat(201)]) {
      expect(acceptsModel(model)).toBe(false);
    }
    expect(acceptsModel("eu.anthropic.claude:1")).toBe(true);
  });

  it("refuses other regions", () => {
    expect(acceptsCheck({ source: "new", key: "x", region: "de" })).toBe(false);
    expect(acceptsCheck({ source: "new", key: "x" })).toBe(false);
  });

  it("has a text for every error code", () => {
    for (const code of langdockErrorCodeSchema.options) {
      expect(langdockErrorText[code].length).toBeGreaterThan(10);
    }
  });
});
