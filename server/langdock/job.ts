import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { LangdockCredential, LangdockJob, LangdockStart } from "../../shared/langdock";
import { signalProcess, stopProcess } from "../core/process";
import type { LangdockScript, ScriptFailure } from "./script";

const STOP_GRACE_MS = 2000;

const IDLE: LangdockJob = {
  id: null,
  phase: "idle",
  models: [],
  defaultModel: null,
  defaultSmallModel: null,
  paseo: null,
  error: null,
};

type OnStart = (child: ChildProcessWithoutNullStreams) => void;

/**
 * Checks and saves as one background job at a time. The daemon gives up on a
 * plugin request after 30 seconds and Langdock can need longer, so a request
 * only starts the job and the app polls its state.
 */
export class LangdockJobRunner {
  private job: LangdockJob = IDLE;
  private child: ChildProcessWithoutNullStreams | null = null;
  private disposed = false;

  constructor(
    private readonly script: LangdockScript,
    private readonly onSaveEnded: () => void,
  ) {}

  state(): LangdockJob {
    return this.job;
  }

  check(credential: LangdockCredential): LangdockStart {
    return this.start("checking", async (onStart) => {
      const answer = await this.script.check(credential, onStart);
      if (!answer.ok) return answer;
      const { models, defaultModel, defaultSmallModel } = answer;
      return { phase: "checked", models, defaultModel, defaultSmallModel };
    });
  }

  save(credential: LangdockCredential, model: string, smallModel: string): LangdockStart {
    return this.start("saving", async (onStart) => {
      const answer = await this.script.save(credential, model, smallModel, onStart);
      return answer.ok ? { phase: "saved", paseo: answer.paseo } : answer;
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    if (this.child) await stopProcess(this.child, STOP_GRACE_MS);
  }

  /** For the exit of the daemon process: no time to wait. */
  killNow(): void {
    if (this.child) signalProcess(this.child, "SIGKILL");
  }

  private start(
    phase: "checking" | "saving",
    work: (onStart: OnStart) => Promise<Partial<LangdockJob> | ScriptFailure>,
  ): LangdockStart {
    if (this.disposed) return { accepted: false, job: { ...IDLE, phase: "failed", error: "internal" } };
    if (this.child || this.job.phase === "checking" || this.job.phase === "saving") {
      return { accepted: false, job: this.job };
    }
    const id = randomUUID();
    const started: LangdockJob = { ...IDLE, id, phase };
    this.job = started;
    void work((child) => {
      this.child = child;
    })
      .catch((): ScriptFailure => ({ ok: false, error: "internal" }))
      .then((result) => {
        this.child = null;
        this.job =
          "ok" in result ? { ...started, phase: "failed", error: result.error } : { ...started, ...result };
        if (phase === "saving") this.onSaveEnded();
      });
    return { accepted: true, job: started };
  }
}
