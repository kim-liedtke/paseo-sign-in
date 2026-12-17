import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { z } from "zod";
import {
  langdockPaseoSchema,
  langdockRegionSchema,
  SCRIPT_ERROR_CODES,
  type LangdockCredential,
  type LangdockErrorCode,
} from "../../shared/langdock";
import type { Launch } from "../core/launch";
import { runToEnd, type RunOptions } from "../core/process";

/**
 * The host's own Langdock setup. It checks the key, writes ~/.langdock.env and
 * writes the Paseo provider entry. The plugin only starts it and reads its
 * JSON answer.
 */
export const LANGDOCK_COMMAND = "setup-langdock-creds";

const text = z.string().nullish().transform((value) => value || null);

const statusAnswer = z.object({
  ok: z.literal(true),
  langdockOnly: z.boolean(),
  configured: z.boolean(),
  region: langdockRegionSchema.nullish().catch(null).transform((value) => value ?? null),
  baseUrl: text,
  model: text,
  smallModel: text,
});
const checkAnswer = z.object({
  ok: z.literal(true),
  models: z.array(z.string()).min(1),
  defaultModel: z.string(),
  defaultSmallModel: z.string(),
});
const saveAnswer = z.object({ ok: z.literal(true), paseo: langdockPaseoSchema });
const anyAnswer = z.looseObject({ version: z.literal(1), ok: z.boolean() });
const scriptErrorCode = z.enum(SCRIPT_ERROR_CODES);

export type ScriptStatus = z.infer<typeof statusAnswer>;
export type ScriptCheck = z.infer<typeof checkAnswer>;
export type ScriptSave = z.infer<typeof saveAnswer>;
export type ScriptFailure = { ok: false; error: LangdockErrorCode };
type OnStart = (child: ChildProcessWithoutNullStreams) => void;

export interface LangdockScript {
  status(): Promise<ScriptStatus | ScriptFailure>;
  check(credential: LangdockCredential, onStart?: OnStart): Promise<ScriptCheck | ScriptFailure>;
  save(
    credential: LangdockCredential,
    model: string,
    smallModel: string,
    onStart?: OnStart,
  ): Promise<ScriptSave | ScriptFailure>;
}

// Only the code of a failure is passed on. The script's message could repeat
// what Langdock answered.
function readAnswer<T>(stdout: string, success: z.ZodType<T>): T | ScriptFailure {
  let data: unknown;
  try {
    data = JSON.parse(stdout);
  } catch {
    return { ok: false, error: "bad_output" };
  }
  const answer = anyAnswer.safeParse(data);
  if (!answer.success) return { ok: false, error: "bad_output" };
  if (!answer.data.ok) {
    const code = scriptErrorCode.safeParse(answer.data.error);
    return { ok: false, error: code.success ? code.data : "internal" };
  }
  const result = success.safeParse(data);
  return result.success ? result.data : { ok: false, error: "bad_output" };
}

export function createLangdockScript(
  launch: Launch,
  limits: { statusMs?: number; checkMs?: number; saveMs?: number } = {},
): LangdockScript {
  async function run<T>(
    args: readonly string[],
    timeoutMs: number,
    success: z.ZodType<T>,
    options?: RunOptions,
  ): Promise<T | ScriptFailure> {
    const result = await runToEnd(launch, args, timeoutMs, options);
    if (result.spawnError) {
      return { ok: false, error: result.spawnError === "ENOENT" ? "script_missing" : "internal" };
    }
    if (result.timedOut) return { ok: false, error: "timed_out" };
    return readAnswer(result.stdout, success);
  }

  // The key goes to the standard input. Arguments are visible to every user of the host.
  const credentialArgs = (credential: LangdockCredential) =>
    credential.source === "new" ? ["--region", credential.region] : ["--stored-key"];
  const input = (credential: LangdockCredential) =>
    credential.source === "new" ? `${credential.key}\n` : undefined;

  return {
    status: () => run(["--status", "--json"], limits.statusMs ?? 15_000, statusAnswer),
    check: (credential, onStart) =>
      run(["--check", "--json", ...credentialArgs(credential)], limits.checkMs ?? 150_000, checkAnswer, {
        input: input(credential),
        onStart,
      }),
    save: (credential, model, smallModel, onStart) =>
      run(
        ["--save", "--json", ...credentialArgs(credential), "--model", model, "--small-model", smallModel],
        limits.saveMs ?? 300_000,
        saveAnswer,
        { input: input(credential), onStart },
      ),
  };
}
