import { describe, expect, it, vi } from "vitest";
import type { ScriptFailure, ScriptStatus } from "../server/langdock/script";
import { createStatusReader } from "../server/langdock/view";
import { listStatusRpc, type ProviderStatus } from "../shared/contracts";

const NOW = Date.parse("2030-01-01T00:00:00.000Z");
const CLAUDE: ProviderStatus = {
  provider: "claude",
  label: "Claude Code",
  state: "signed_in",
  email: "user@example.test",
  organization: null,
  plan: null,
  method: null,
  expiresAt: null,
  detail: null,
  checkedAt: "2030-01-01T00:00:00.000Z",
};
const SET_UP: ScriptStatus = {
  ok: true,
  langdockOnly: true,
  configured: true,
  region: "us",
  baseUrl: "https://api.langdock.com/anthropic/eu",
  model: "big",
  smallModel: "small",
};

function readerFor(answer: ScriptStatus | ScriptFailure, claudeCommand = "claude") {
  let time = NOW;
  const langdock = vi.fn(async () => answer);
  const providers = vi.fn(async () => [CLAUDE]);
  const reader = createStatusReader({ langdock, providers, claudeCommand: async () => claudeCommand, now: () => time });
  return { reader, langdock, providers, pass: (ms: number) => (time += ms) };
}

describe("createStatusReader", () => {
  it("shows only Langdock on a Langdock-only account", async () => {
    const { reader, providers } = readerFor(SET_UP);
    const answer = await reader.read();
    expect(answer).toEqual({
      providers: [],
      langdock: {
        state: "ready",
        publicAddress: true,
        region: "us",
        model: "big",
        smallModel: "small",
        checkedAt: "2030-01-01T00:00:00.000Z",
      },
    });
    expect(listStatusRpc.output.safeParse(answer).success).toBe(true);
    expect(providers).not.toHaveBeenCalled();
  });

  it("says that no key is stored", async () => {
    const { reader } = readerFor({ ...SET_UP, configured: false, baseUrl: null, model: null, smallModel: null });
    expect((await reader.read()).langdock).toMatchObject({ state: "no_key", publicAddress: true, model: null });
  });

  it.each([
    ["an account with Langdock next to claude.ai", { ...SET_UP, langdockOnly: false }],
    ["a host without the script", { ok: false, error: "script_missing" }],
    ["an older script", { ok: false, error: "bad_output" }],
  ] as [string, ScriptStatus | ScriptFailure][])("leaves %s as it is", async (_name, answer) => {
    expect(await readerFor(answer).reader.read()).toEqual({ providers: [CLAUDE], langdock: null });
  });

  it("does not offer a claude.ai sign-in when the script fails", async () => {
    for (const error of ["bad_output", "timed_out", "internal"] as const) {
      const answer = await readerFor({ ok: false, error }, "/usr/local/bin/claude-langdock").reader.read();
      expect(answer.providers).toEqual([]);
      expect(answer.langdock).toMatchObject({ state: "unavailable", model: null });
    }
  });

  it("shows Claude when the claude command only looks similar", async () => {
    for (const command of ["/opt/claude-langdock/claude", "my-claude-langdock"]) {
      expect((await readerFor({ ok: false, error: "timed_out" }, command).reader.read()).langdock).toBeNull();
    }
  });

  it("does not wait for ever for the claude command", async () => {
    const reader = createStatusReader({
      langdock: async () => ({ ok: false, error: "timed_out" }),
      providers: async () => [CLAUDE],
      claudeCommand: () => new Promise(() => {}),
      commandTimeoutMs: 50,
    });
    expect(await reader.read()).toEqual({ providers: [CLAUDE], langdock: null });
  });

  it("knows a dedicated deployment", async () => {
    for (const baseUrl of [
      "https://x.example/api/public/anthropic/eu",
      "https://api.langdock.com.evil.example/anthropic/eu",
      "http://api.langdock.com/anthropic/eu",
    ]) {
      expect((await readerFor({ ...SET_UP, baseUrl }).reader.read()).langdock?.publicAddress).toBe(false);
    }
  });

  it("asks the script once for calls at the same time, and again after forget() or the cache time", async () => {
    const { reader, langdock, pass } = readerFor(SET_UP);
    await Promise.all([reader.read(), reader.read()]);
    await reader.read();
    expect(langdock).toHaveBeenCalledTimes(1);
    reader.forget();
    await reader.read();
    expect(langdock).toHaveBeenCalledTimes(2);
    pass(5001);
    await reader.read();
    expect(langdock).toHaveBeenCalledTimes(3);
  });

  it("does not make the providers wait for a slow script", async () => {
    let answer!: (value: ScriptFailure) => void;
    const providers = vi.fn(async () => [CLAUDE]);
    const reader = createStatusReader({
      langdock: () => new Promise((resolve) => (answer = resolve)),
      providers,
      claudeCommand: async () => "claude",
      headStartMs: 20,
    });
    const reading = reader.read();
    expect(providers).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(providers).toHaveBeenCalledTimes(1);
    answer({ ok: false, error: "timed_out" });
    expect(await reading).toEqual({ providers: [CLAUDE], langdock: null });
    expect(providers).toHaveBeenCalledTimes(1);
  });
});
