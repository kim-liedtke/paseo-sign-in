import { describe, expect, it } from "vitest";
import { createLangdockScript } from "../server/langdock/script";
import type { LangdockCredential } from "../shared/langdock";
import { fakeLangdock, isRunning, sleep } from "./helpers";

const NEW_KEY: LangdockCredential = { source: "new", key: "secret-key", region: "eu" };
const STORED: LangdockCredential = { source: "stored" };
const STATUS = {
  version: 1,
  ok: true,
  langdockOnly: true,
  configured: true,
  region: "eu",
  baseUrl: "https://api.langdock.com/anthropic/eu",
  model: "big",
  smallModel: "small",
  models: ["big", "small"],
  promptCaching: true,
};
const CHECK = { version: 1, ok: true, models: ["big", "small"], defaultModel: "big", defaultSmallModel: "small" };
const SAVE = { version: 1, ok: true, model: "big", smallModel: "small", promptCaching: false, paseo: "loaded" };

describe("setup-langdock-creds calls", () => {
  it("gives a new key on stdin and never as an argument", async () => {
    const fake = fakeLangdock(CHECK);
    await createLangdockScript(fake.launch).check(NEW_KEY);
    expect(fake.recorded()).toEqual({ args: ["--check", "--json", "--region", "eu"], input: "secret-key\n" });
  });

  it("uses the stored key without input", async () => {
    const fake = fakeLangdock(SAVE);
    await createLangdockScript(fake.launch).save(STORED, "m1", "m2");
    expect(fake.recorded()).toEqual({
      args: ["--save", "--json", "--stored-key", "--model", "m1", "--small-model", "m2"],
      input: "",
    });
  });

  it("asks for the status without input", async () => {
    const fake = fakeLangdock(STATUS);
    await createLangdockScript(fake.launch).status();
    expect(fake.recorded()).toEqual({ args: ["--status", "--json"], input: "" });
  });
});

describe("setup-langdock-creds answers", () => {
  it("reads status, check and save answers", async () => {
    expect(await createLangdockScript(fakeLangdock(STATUS).launch).status()).toEqual({
      ok: true,
      langdockOnly: true,
      configured: true,
      region: "eu",
      baseUrl: "https://api.langdock.com/anthropic/eu",
      model: "big",
      smallModel: "small",
    });
    expect(await createLangdockScript(fakeLangdock(CHECK).launch).check(NEW_KEY)).toEqual({
      ok: true,
      models: ["big", "small"],
      defaultModel: "big",
      defaultSmallModel: "small",
    });
    expect(await createLangdockScript(fakeLangdock(SAVE).launch).save(STORED, "big", "small")).toEqual({
      ok: true,
      paseo: "loaded",
    });
  });

  it("reads the status of an account without a key", async () => {
    const empty = { version: 1, ok: true, langdockOnly: true, configured: false };
    expect(await createLangdockScript(fakeLangdock(empty).launch).status()).toEqual({
      ok: true,
      langdockOnly: true,
      configured: false,
      region: null,
      baseUrl: null,
      model: null,
      smallModel: null,
    });
  });

  it("reads a region it does not know as none", async () => {
    const answer = await createLangdockScript(fakeLangdock({ ...STATUS, region: "ap" }).launch).status();
    expect(answer).toMatchObject({ ok: true, configured: true, region: null });
  });

  it.each([
    ["a known code", { version: 1, ok: false, error: "unauthorized", message: "x" }, "unauthorized"],
    ["an unknown code", { version: 1, ok: false, error: "new_code" }, "internal"],
    ["a code that only the plugin uses", { version: 1, ok: false, error: "script_missing" }, "internal"],
    ["no code", { version: 1, ok: false }, "internal"],
    ["another version", { ...CHECK, version: 2 }, "bad_output"],
    ["a missing field", { version: 1, ok: true, models: ["big"] }, "bad_output"],
    ["no ok field", { version: 1 }, "bad_output"],
    ["a list", [CHECK], "bad_output"],
    ["the usage text of an older script", "Usage: setup-langdock-creds", "bad_output"],
    ["no output", "", "bad_output"],
  ])("maps %s", async (_name, output, error) => {
    const script = createLangdockScript(fakeLangdock(output, { FAKE_LD_EXIT: "1" }).launch);
    expect(await script.check(NEW_KEY)).toEqual({ ok: false, error });
  });

  it("does not use the exit code", async () => {
    const script = createLangdockScript(fakeLangdock(SAVE, { FAKE_LD_EXIT: "1" }).launch);
    expect(await script.save(STORED, "big", "small")).toMatchObject({ ok: true });
  });

  it("says when the script is not installed", async () => {
    const script = createLangdockScript({ command: "no-such-langdock-script", args: [], env: process.env });
    expect(await script.status()).toEqual({ ok: false, error: "script_missing" });
  });

  it("never returns text of the script", async () => {
    const fake = fakeLangdock(
      { version: 1, ok: false, error: "network", message: "failed with secret-key" },
      { FAKE_LD_ERR: "secret-key" },
    );
    expect(JSON.stringify(await createLangdockScript(fake.launch).check(NEW_KEY))).not.toContain("secret-key");
  });

  it("stops a slow script", async () => {
    const fake = fakeLangdock(CHECK, { FAKE_LD_DELAY: "20000" });
    const script = createLangdockScript(fake.launch, { checkMs: 600 });
    expect(await script.check(NEW_KEY)).toEqual({ ok: false, error: "timed_out" });
    await sleep(100);
    expect(isRunning(fake.pidFile)).toBe(false);
  });
});
