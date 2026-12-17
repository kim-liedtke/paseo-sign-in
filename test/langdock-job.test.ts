import { existsSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { LangdockJobRunner } from "../server/langdock/job";
import { createLangdockScript, type LangdockScript } from "../server/langdock/script";
import type { LangdockCredential } from "../shared/langdock";
import { fakeLangdock, isRunning, sleep } from "./helpers";

const KEY: LangdockCredential = { source: "new", key: "secret-key", region: "eu" };
const CHECK = { version: 1, ok: true, models: ["big", "small"], defaultModel: "big", defaultSmallModel: "small" };
const SAVE = { version: 1, ok: true, paseo: "written" };
const DENIED = { version: 1, ok: false, error: "unauthorized" };

function runnerFor(output: unknown, env: Record<string, string> = {}) {
  const fake = fakeLangdock(output, env);
  const onSaveEnded = vi.fn();
  const runner = new LangdockJobRunner(createLangdockScript(fake.launch), onSaveEnded);
  const ended = () =>
    vi.waitFor(() => expect(["checked", "saved", "failed"]).toContain(runner.state().phase), { timeout: 5000 });
  return { fake, runner, onSaveEnded, ended };
}

describe("LangdockJobRunner", () => {
  it("is idle before the first job", () => {
    expect(runnerFor(CHECK).runner.state()).toMatchObject({ id: null, phase: "idle", models: [], error: null });
  });

  it("answers at once and shows the models when the check ends", async () => {
    const { runner, ended, onSaveEnded } = runnerFor(CHECK);
    const start = runner.check(KEY);
    expect(start).toMatchObject({ accepted: true, job: { phase: "checking", models: [] } });
    await ended();
    expect(runner.state()).toEqual({
      id: start.job.id,
      phase: "checked",
      models: ["big", "small"],
      defaultModel: "big",
      defaultSmallModel: "small",
      paseo: null,
      error: null,
    });
    expect(onSaveEnded).not.toHaveBeenCalled();
  });

  it("shows how Paseo took a save", async () => {
    const { runner, ended, onSaveEnded } = runnerFor(SAVE);
    expect(runner.save(KEY, "big", "small").job.phase).toBe("saving");
    await ended();
    expect(runner.state()).toMatchObject({ phase: "saved", paseo: "written" });
    expect(onSaveEnded).toHaveBeenCalledTimes(1);
  });

  it("shows the error code of a failed job", async () => {
    const { runner, ended, onSaveEnded } = runnerFor(DENIED);
    runner.save(KEY, "big", "small");
    await ended();
    expect(runner.state()).toMatchObject({ phase: "failed", error: "unauthorized" });
    expect(onSaveEnded).toHaveBeenCalledTimes(1);
  });

  it("refuses a second job while one runs", async () => {
    const { runner, ended } = runnerFor(CHECK, { FAKE_LD_DELAY: "200" });
    const first = runner.check(KEY);
    const second = runner.save(KEY, "big", "small");
    expect(second.accepted).toBe(false);
    expect(second.job).toEqual(first.job);
    await ended();
    expect(runner.state().id).toBe(first.job.id);
  });

  it("starts a new job after one ended", async () => {
    const answers = [
      { ok: false as const, error: "network" as const },
      { ok: true as const, models: ["big"], defaultModel: "big", defaultSmallModel: "big" },
    ];
    const script = { check: async () => answers.shift()! } as unknown as LangdockScript;
    const runner = new LangdockJobRunner(script, () => {});
    const first = runner.check(KEY);
    await vi.waitFor(() => expect(runner.state().phase).toBe("failed"));
    const second = runner.check(KEY);
    expect(second.accepted).toBe(true);
    expect(second.job).toMatchObject({ phase: "checking", error: null });
    expect(second.job.id).not.toBe(first.job.id);
    await vi.waitFor(() => expect(runner.state().phase).toBe("checked"));
  });

  it("ends as failed when the script runner throws", async () => {
    const script = { check: () => Promise.reject(new Error("secret-key")) } as unknown as LangdockScript;
    const runner = new LangdockJobRunner(script, () => {});
    runner.check(KEY);
    await vi.waitFor(() => expect(runner.state()).toMatchObject({ phase: "failed", error: "internal" }));
  });

  it("keeps no key", async () => {
    const { runner, ended } = runnerFor(DENIED);
    const start = runner.check(KEY);
    expect(JSON.stringify(start)).not.toContain("secret-key");
    expect(JSON.stringify(runner.state())).not.toContain("secret-key");
    await ended();
    expect(JSON.stringify(runner.state())).not.toContain("secret-key");
  });

  it("stops the script on dispose and takes no new job", async () => {
    const { runner, fake } = runnerFor(CHECK, { FAKE_LD_DELAY: "20000" });
    runner.check(KEY);
    await vi.waitFor(() => expect(existsSync(fake.pidFile)).toBe(true), { timeout: 5000 });
    await sleep(50);
    expect(isRunning(fake.pidFile)).toBe(true);
    await runner.dispose();
    expect(isRunning(fake.pidFile)).toBe(false);
    expect(runner.check(KEY)).toMatchObject({ accepted: false, job: { phase: "failed", error: "internal" } });
  });
});
