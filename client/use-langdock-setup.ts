import type { QueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  langdockCredentialSchema,
  langdockErrorText,
  type LangdockCredential,
  type LangdockJob,
  type LangdockRegion,
  type LangdockStart,
  type LangdockStatus,
} from "../shared/langdock";
import { STATUS_KEY, watchUntilEnded } from "./login-traces";

const OTHER_SETUP = "Another setup is running for this account. Try again in a few minutes.";
const JOB_GONE = "The host restarted during the setup. Check the state below and try again.";
const REQUEST_FAILED = "The request failed. Try again.";
const NOT_A_KEY = "A Langdock key does not have such characters. Copy the key again.";

// A save ends after five minutes at the latest. Follow it for six.
const FOLLOW_MS = 6 * 60 * 1000;

export type LangdockStep = "closed" | "key" | "checking" | "models" | "saving" | "saved";

interface FormState {
  step: LangdockStep;
  message: string | null;
  // Lives only here, in the state of the open screen. It is never put into a
  // query or a mutation, because the app keeps those in its cache.
  key: string;
  region: LangdockRegion;
  // Whether the check used the typed key or the one stored on the host.
  source: LangdockCredential["source"];
  models: string[];
  model: string | null;
  smallModel: string | null;
  paseo: LangdockJob["paseo"];
  // The job of this screen. A job of another device has another id.
  jobId: string | null;
}

const NO_MODELS = { models: [], model: null, smallModel: null };

export interface LangdockSetupOptions {
  queryClient: QueryClient;
  /** True while no key is stored: the form is open without a click. */
  startOpen: boolean;
  /** What is stored on the host. A change starts from it. */
  current: Pick<LangdockStatus, "region" | "model" | "smallModel">;
  check(credential: LangdockCredential): Promise<LangdockStart>;
  save(credential: LangdockCredential, model: string, smallModel: string): Promise<LangdockStart>;
  readState(): Promise<LangdockJob>;
  pollMs?: number;
}

export function useLangdockSetup(options: LangdockSetupOptions) {
  const { queryClient, startOpen } = options;
  const pollMs = options.pollMs ?? 2000;
  const [form, setForm] = useState<FormState>({
    step: startOpen ? "key" : "closed",
    message: null,
    key: "",
    region: "eu",
    source: "new",
    ...NO_MODELS,
    paseo: null,
    jobId: null,
  });
  const change = (fields: Partial<FormState>) => setForm((current) => ({ ...current, ...fields }));
  const busy = form.step === "checking" || form.step === "saving";

  const latest = useRef({ form, options });
  latest.current = { form, options };
  const readStatusAgain = () => void queryClient.invalidateQueries({ queryKey: STATUS_KEY });

  // The host saves, but this screen does not poll the save. Follow it, so the
  // sidebar learns the result. Without an id, follow whatever save runs.
  const followSave = (jobId?: string | null) => {
    const { readState } = latest.current.options;
    const hasEnded = async () => {
      const job = await readState();
      return job.phase !== "saving" || (jobId !== undefined && job.id !== jobId);
    };
    void watchUntilEnded(queryClient, hasEnded, pollMs, Math.ceil(FOLLOW_MS / pollMs));
  };

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const last = latest.current.form;
      if (last.step === "saving" && last.jobId) followSave(last.jobId);
    };
    // Runs only when the screen opens and closes.
  }, []);

  // Another device stored or removed the key. Leave a form alone that the user fills in.
  useEffect(() => {
    setForm((current) => {
      if (startOpen && current.step === "closed") return { ...current, step: "key" };
      if (!startOpen && current.step === "key" && current.key === "") return { ...current, step: "closed" };
      return current;
    });
  }, [startOpen]);

  /** The step to return to when the running check or save did not succeed. */
  const back = (current: FormState): LangdockStep => {
    if (current.step === "saving") return "models";
    return current.source === "stored" ? "closed" : "key";
  };
  const stop = (message: string) =>
    setForm((current) => ({ ...current, step: back(current), message, jobId: null }));

  /** Shows the state of the job. Returns false when there is nothing left to wait for. */
  const takeJob = (job: LangdockJob): boolean => {
    const { step } = latest.current.form;
    if (job.id !== latest.current.form.jobId) {
      stop(JOB_GONE);
      readStatusAgain();
    } else if (job.phase === "checked") {
      const { current } = latest.current.options;
      const offered = (inUse: string | null, suggested: string | null) =>
        inUse !== null && job.models.includes(inUse) ? inUse : suggested;
      change({
        step: "models",
        message: null,
        models: job.models,
        model: offered(current.model, job.defaultModel),
        smallModel: offered(current.smallModel, job.defaultSmallModel),
        jobId: null,
      });
    } else if (job.phase === "saved") {
      change({ step: "saved", message: null, key: "", ...NO_MODELS, paseo: job.paseo, jobId: null });
      readStatusAgain();
    } else if (job.phase === "failed") {
      stop(langdockErrorText[job.error ?? "internal"]);
      if (step === "saving") readStatusAgain();
    } else {
      return true;
    }
    return false;
  };

  // Poll while a job of this screen runs.
  useEffect(() => {
    if (!form.jobId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      let job: LangdockJob | null = null;
      try {
        job = await latest.current.options.readState();
      } catch {
        // The host did not answer this time. Try again.
      }
      if (stopped) return;
      if (job && !takeJob(job)) return;
      timer = setTimeout(() => void poll(), pollMs);
    };
    timer = setTimeout(() => void poll(), pollMs);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [form.jobId, pollMs]);

  async function begin(step: "checking" | "saving", request: () => Promise<LangdockStart>) {
    try {
      const { accepted, job } = await request();
      if (!mounted.current) {
        if (accepted && step === "saving") followSave(job.id);
      } else if (accepted) {
        change({ jobId: job.id });
      } else {
        stop(OTHER_SETUP);
      }
    } catch {
      if (mounted.current) stop(REQUEST_FAILED);
      // The host can have started the save before the connection broke.
      if (step === "saving") followSave();
    }
  }

  function credentialOf(source: LangdockCredential["source"]): LangdockCredential | null {
    if (source === "stored") return { source };
    // A key copied from a page or a mail can have line breaks in it.
    const key = form.key.replace(/\s+/g, "");
    const credential = langdockCredentialSchema.safeParse({ source, key, region: form.region });
    return credential.success ? credential.data : null;
  }

  return {
    step: form.step,
    message: form.message,
    key: form.key,
    region: form.region,
    models: form.models,
    model: form.model,
    smallModel: form.smallModel,
    paseo: form.paseo,

    // Another key or region can have other models, so the old list goes.
    setKey(key: string) {
      if (!busy) change({ key, step: "key", message: null, source: "new", ...NO_MODELS });
    },
    setRegion(region: LangdockRegion) {
      if (!busy) change({ region, step: "key", message: null, source: "new", ...NO_MODELS });
    },
    setModel: (model: string) => change({ model }),
    setSmallModel: (smallModel: string) => change({ smallModel }),

    replaceKey() {
      if (busy) return;
      const region = options.current.region ?? form.region;
      change({ step: "key", message: null, key: "", region, source: "new", ...NO_MODELS });
    },
    changeModels() {
      if (busy) return;
      change({ step: "checking", message: null, key: "", source: "stored", ...NO_MODELS });
      void begin("checking", () => options.check({ source: "stored" }));
    },
    close() {
      if (!busy) change({ step: startOpen ? "key" : "closed", message: null, key: "", ...NO_MODELS });
    },

    submitKey() {
      if (form.step !== "key" || form.key.trim() === "") return;
      const credential = credentialOf("new");
      if (!credential) return change({ message: NOT_A_KEY });
      change({ step: "checking", message: null, source: "new" });
      void begin("checking", () => options.check(credential));
    },
    submitModels() {
      const { model, smallModel } = form;
      const credential = credentialOf(form.source);
      if (form.step !== "models" || !model || !smallModel || !credential) return;
      change({ step: "saving", message: null });
      void begin("saving", () => options.save(credential, model, smallModel));
    },
  };
}
