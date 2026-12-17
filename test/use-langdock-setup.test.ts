import { QueryClient } from "@tanstack/react-query";
import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";
import { STATUS_KEY } from "../client/login-traces";
import { useLangdockSetup } from "../client/use-langdock-setup";
import { langdockErrorText, type LangdockJob, type LangdockStart } from "../shared/langdock";
import { sleep } from "./helpers";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const job = (fields: Partial<LangdockJob>): LangdockJob => ({
  id: "job-1",
  phase: "checking",
  models: [],
  defaultModel: null,
  defaultSmallModel: null,
  paseo: null,
  error: null,
  ...fields,
});
const CHECKED = job({
  phase: "checked",
  models: ["big", "mid", "small"],
  defaultModel: "big",
  defaultSmallModel: "small",
});
const SAVING = job({ id: "job-2", phase: "saving" });
const SAVED = job({ id: "job-2", phase: "saved", paseo: "loaded" });

/** The hook on a screen, with a host whose job state the test sets. */
type Current = { region: "eu" | "us" | null; model: string | null; smallModel: string | null };
const NOTHING: Current = { region: null, model: null, smallModel: null };
async function openScreen(startOpen = true, current: Current = NOTHING) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(STATUS_KEY, { providers: [], langdock: null });
  const host = { state: job({ id: null, phase: "idle" }) };
  const answer = (start: LangdockJob): LangdockStart => {
    host.state = start;
    return { accepted: true, job: start };
  };
  const check = vi.fn(async (_credential: unknown): Promise<LangdockStart> => answer(job({})));
  const save = vi.fn(async (..._args: unknown[]): Promise<LangdockStart> => answer(SAVING));
  const readState = vi.fn(async () => host.state);
  const view = { current: null as unknown as ReturnType<typeof useLangdockSetup> };
  function Screen(props: { startOpen: boolean }) {
    view.current = useLangdockSetup({ queryClient, check, save, readState, current, pollMs: 5, startOpen: props.startOpen });
    return null;
  }
  let screen!: ReturnType<typeof create>;
  await act(async () => {
    screen = create(createElement(Screen, { startOpen }));
  });
  return {
    view,
    check,
    save,
    queryClient,
    /** Runs an action and lets the requests and the polling go on. */
    run: (action: () => void) =>
      act(async () => {
        action();
        await sleep(30);
      }),
    hostSays: (state: LangdockJob) =>
      act(async () => {
        host.state = state;
        await sleep(30);
      }),
    setStartOpen: (next: boolean) => act(async () => screen.update(createElement(Screen, { startOpen: next }))),
    unmount: () => act(async () => screen.unmount()),
    setHost: (state: LangdockJob) => {
      host.state = state;
    },
    statusIsOld: () => queryClient.getQueryState(STATUS_KEY)?.isInvalidated,
  };
}

async function openAtModels() {
  const screen = await openScreen();
  await screen.run(() => screen.view.current.setKey("secret-key"));
  await screen.run(() => screen.view.current.submitKey());
  await screen.hostSays(CHECKED);
  expect(screen.view.current.step).toBe("models");
  return screen;
}

describe("useLangdockSetup", () => {
  it("goes from key to models to saved", async () => {
    const screen = await openScreen();
    const { view } = screen;
    expect(view.current).toMatchObject({ step: "key", region: "eu", message: null });
    await screen.run(() => view.current.setKey("secret-key"));
    await screen.run(() => view.current.submitKey());
    expect(view.current.step).toBe("checking");
    expect(screen.check).toHaveBeenCalledWith({ source: "new", key: "secret-key", region: "eu" });

    await screen.hostSays(CHECKED);
    expect(view.current).toMatchObject({
      step: "models",
      models: ["big", "mid", "small"],
      model: "big",
      smallModel: "small",
    });
    await screen.run(() => view.current.setModel("mid"));
    await screen.run(() => view.current.submitModels());
    expect(view.current.step).toBe("saving");
    expect(screen.save).toHaveBeenCalledWith({ source: "new", key: "secret-key", region: "eu" }, "mid", "small");
    expect(screen.statusIsOld()).toBe(false);

    await screen.hostSays(SAVED);
    expect(view.current).toMatchObject({ step: "saved", paseo: "loaded", key: "", message: null });
    expect(screen.statusIsOld()).toBe(true);
  });

  it("removes whitespace from a pasted key", async () => {
    const screen = await openScreen();
    await screen.run(() => screen.view.current.setKey(" ab\n cd "));
    await screen.run(() => screen.view.current.submitKey());
    expect(screen.check).toHaveBeenCalledWith({ source: "new", key: "abcd", region: "eu" });
  });

  it("does not send an empty key or one with characters that a key cannot have", async () => {
    const screen = await openScreen();
    await screen.run(() => screen.view.current.submitKey());
    expect(screen.view.current.message).toBeNull();
    await screen.run(() => screen.view.current.setKey("käse"));
    await screen.run(() => screen.view.current.submitKey());
    expect(screen.check).not.toHaveBeenCalled();
    expect(screen.view.current).toMatchObject({
      step: "key",
      message: "A Langdock key does not have such characters. Copy the key again.",
    });
  });

  it("checks again after the key or region changed", async () => {
    for (const change of ["key", "region"] as const) {
      const screen = await openAtModels();
      await screen.run(() =>
        change === "key" ? screen.view.current.setKey("other-key") : screen.view.current.setRegion("us"),
      );
      expect(screen.view.current).toMatchObject({ step: "key", models: [], model: null, smallModel: null });
      await screen.run(() => screen.view.current.submitModels());
      expect(screen.save).not.toHaveBeenCalled();
    }
  });

  it("does not take over a job of another device", async () => {
    const screen = await openScreen();
    screen.check.mockResolvedValueOnce({ accepted: false, job: job({ id: "other" }) });
    await screen.run(() => screen.view.current.setKey("secret-key"));
    await screen.run(() => screen.view.current.submitKey());
    const expected = {
      step: "key",
      message: "Another setup is running for this account. Try again in a few minutes.",
      models: [],
    };
    expect(screen.view.current).toMatchObject(expected);
    await screen.hostSays({ ...CHECKED, id: "other" });
    expect(screen.view.current).toMatchObject(expected);
  });

  it.each([
    ["the host is idle", job({ id: null, phase: "idle" })],
    ["another job took its place", { ...CHECKED, id: "other" }],
  ])("stops waiting when the job is gone: %s", async (_name, state) => {
    const screen = await openAtModels();
    await screen.run(() => screen.view.current.submitModels());
    await screen.hostSays(state);
    expect(screen.view.current).toMatchObject({
      step: "models",
      message: "The host restarted during the setup. Check the state below and try again.",
    });
    expect(screen.statusIsOld()).toBe(true);
  });

  it("follows a save after the screen closed", async () => {
    const screen = await openAtModels();
    await screen.run(() => screen.view.current.submitModels());
    await screen.unmount();
    await sleep(40);
    expect(screen.statusIsOld()).toBe(false);
    screen.setHost(SAVED);
    await sleep(40);
    expect(screen.statusIsOld()).toBe(true);
  });

  it("follows a save whose request is answered after the screen closed", async () => {
    const screen = await openAtModels();
    let answer!: (start: LangdockStart) => void;
    screen.save.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    await screen.run(() => screen.view.current.submitModels());
    await screen.unmount();
    screen.setHost(SAVED);
    answer({ accepted: true, job: SAVING });
    await sleep(40);
    expect(screen.statusIsOld()).toBe(true);
  });

  it("keeps the key out of the app cache", async () => {
    const screen = await openScreen();
    const cached = () =>
      JSON.stringify([
        screen.queryClient.getQueryCache().getAll().map((query) => [query.queryKey, query.state]),
        screen.queryClient.getMutationCache().getAll().map((mutation) => mutation.state),
      ]);
    await screen.run(() => screen.view.current.setKey("secret-key"));
    await screen.run(() => screen.view.current.submitKey());
    expect(cached()).not.toContain("secret-key");
    await screen.hostSays(CHECKED);
    await screen.run(() => screen.view.current.submitModels());
    expect(cached()).not.toContain("secret-key");
    await screen.hostSays(SAVED);
    expect(cached()).not.toContain("secret-key");
  });

  it("shows the fixed text of a failed job", async () => {
    const screen = await openScreen();
    await screen.run(() => screen.view.current.setKey("secret-key"));
    await screen.run(() => screen.view.current.submitKey());
    await screen.hostSays(job({ phase: "failed", error: "unauthorized" }));
    expect(screen.view.current).toMatchObject({
      step: "key",
      key: "secret-key",
      message: langdockErrorText.unauthorized,
    });
  });

  it("returns to the models when the save failed", async () => {
    const screen = await openAtModels();
    await screen.run(() => screen.view.current.submitModels());
    await screen.hostSays({ ...SAVING, phase: "failed", error: "model_failed" });
    expect(screen.view.current).toMatchObject({ step: "models", message: langdockErrorText.model_failed });
    expect(screen.statusIsOld()).toBe(true);
  });

  it("says when a request failed", async () => {
    const screen = await openScreen();
    screen.check.mockRejectedValueOnce(new Error("offline"));
    await screen.run(() => screen.view.current.setKey("secret-key"));
    await screen.run(() => screen.view.current.submitKey());
    expect(screen.view.current).toMatchObject({ step: "key", message: "The request failed. Try again." });
  });

  it("changes the models with the stored key", async () => {
    const screen = await openScreen(false);
    expect(screen.view.current.step).toBe("closed");
    await screen.run(() => screen.view.current.changeModels());
    expect(screen.check).toHaveBeenCalledWith({ source: "stored" });
    await screen.hostSays(CHECKED);
    await screen.run(() => screen.view.current.submitModels());
    expect(screen.save).toHaveBeenCalledWith({ source: "stored" }, "big", "small");
  });

  it("closes when the check of the stored key failed", async () => {
    const screen = await openScreen(false);
    await screen.run(() => screen.view.current.changeModels());
    await screen.hostSays(job({ phase: "failed", error: "unauthorized" }));
    expect(screen.view.current).toMatchObject({ step: "closed", message: langdockErrorText.unauthorized });
  });

  it("forgets the key when the user closes the form", async () => {
    const screen = await openScreen(false);
    await screen.run(() => screen.view.current.replaceKey());
    expect(screen.view.current.step).toBe("key");
    await screen.run(() => screen.view.current.setKey("secret-key"));
    await screen.run(() => screen.view.current.close());
    expect(screen.view.current).toMatchObject({ step: "closed", key: "" });
  });

  it("follows a status that changed elsewhere, but not while the user types", async () => {
    const screen = await openScreen(true);
    await screen.setStartOpen(false);
    expect(screen.view.current.step).toBe("closed");
    await screen.setStartOpen(true);
    expect(screen.view.current.step).toBe("key");
    await screen.run(() => screen.view.current.setKey("secret-key"));
    await screen.setStartOpen(false);
    expect(screen.view.current).toMatchObject({ step: "key", key: "secret-key" });
  });

  it("starts a change from the models and the region in use", async () => {
    const current = { region: "us" as const, model: "mid", smallModel: "mid" };
    const screen = await openScreen(false, current);
    await screen.run(() => screen.view.current.changeModels());
    await screen.hostSays(CHECKED);
    expect(screen.view.current).toMatchObject({ model: "mid", smallModel: "mid" });
    await screen.run(() => screen.view.current.close());

    await screen.run(() => screen.view.current.replaceKey());
    expect(screen.view.current.region).toBe("us");
    await screen.run(() => screen.view.current.setKey("secret-key"));
    await screen.run(() => screen.view.current.submitKey());
    expect(screen.check).toHaveBeenLastCalledWith({ source: "new", key: "secret-key", region: "us" });
    await screen.hostSays(CHECKED);
    expect(screen.view.current).toMatchObject({ model: "mid", smallModel: "mid" });
  });

  it("suggests a model when the one in use is no longer offered", async () => {
    const screen = await openScreen(false, { region: "eu", model: "gone", smallModel: "mid" });
    await screen.run(() => screen.view.current.changeModels());
    await screen.hostSays(CHECKED);
    expect(screen.view.current).toMatchObject({ model: "big", smallModel: "mid" });
  });

  it.each([["open", false], ["closed", true]])(
    "follows a save whose answer was lost, with the screen %s",
    async (_name, closed) => {
      const screen = await openAtModels();
      let lose!: (error: Error) => void;
      screen.save.mockImplementationOnce(() => new Promise((_resolve, reject) => (lose = reject)));
      await screen.run(() => screen.view.current.submitModels());
      screen.setHost(SAVING);
      if (closed) await screen.unmount();
      await screen.run(() => lose(new Error("connection lost")));
      // The status is read again while the host still saves: that answer is the old one.
      screen.queryClient.setQueryData(STATUS_KEY, { providers: [], langdock: null });
      await sleep(40);
      expect(screen.statusIsOld()).toBe(false);
      screen.setHost(SAVED);
      await sleep(40);
      expect(screen.statusIsOld()).toBe(true);
    },
  );
});
