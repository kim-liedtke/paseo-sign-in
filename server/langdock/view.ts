import { basename } from "node:path";
import type { ProviderStatus } from "../../shared/contracts";
import type { LangdockStatus } from "../../shared/langdock";
import { withTimeout } from "../core/cli-provider";
import type { ScriptFailure, ScriptStatus } from "./script";

// What the daemon runs as Claude on a Langdock-only account with a stored key.
const CLAUDE_THROUGH_LANGDOCK = "claude-langdock";
const PUBLIC_ADDRESS = "https://api.langdock.com/";

export interface StatusView {
  providers: ProviderStatus[];
  langdock: LangdockStatus | null;
}

/**
 * Decides what the Sign-in screen shows. A Langdock-only account gets the
 * Langdock card and no Claude card, because it has no claude.ai sign-in. On
 * such an account the Claude status command would also report "signed in" for
 * any stored key. Every other account gets the providers, as without Langdock.
 */
export function createStatusReader(deps: {
  langdock: () => Promise<ScriptStatus | ScriptFailure>;
  claudeCommand: () => Promise<string>;
  providers: () => Promise<ProviderStatus[]>;
  now?: () => number;
  cacheMs?: number;
  commandTimeoutMs?: number;
  headStartMs?: number;
}): { read(): Promise<StatusView>; forget(): void } {
  const now = deps.now ?? Date.now;
  const cacheMs = deps.cacheMs ?? 5000;
  type Answer = ScriptStatus | ScriptFailure;
  // A running call is shared. A finished answer is reused for the cache time.
  let cached: { value: Promise<Answer>; settledAt: number | null } | null = null;

  function askScript(): Promise<Answer> {
    if (cached && (cached.settledAt === null || now() - cached.settledAt < cacheMs)) return cached.value;
    const value = deps.langdock().catch((): ScriptFailure => ({ ok: false, error: "internal" }));
    const entry: NonNullable<typeof cached> = { value, settledAt: null };
    void value.then(() => {
      entry.settledAt = now();
    });
    cached = entry;
    return value;
  }

  async function claudeRunsThroughLangdock(): Promise<boolean> {
    try {
      const command = await withTimeout(deps.claudeCommand(), deps.commandTimeoutMs ?? 5000);
      return basename(command) === CLAUDE_THROUGH_LANGDOCK;
    } catch {
      return false;
    }
  }

  const langdockView = (fields: Omit<LangdockStatus, "checkedAt">): StatusView => ({
    providers: [],
    langdock: { ...fields, checkedAt: new Date(now()).toISOString() },
  });

  return {
    async read() {
      // The script normally answers at once. When it is slow, the providers do
      // not wait for it: together they could need longer than the 30 seconds
      // after which the daemon gives up on this request.
      let started: Promise<ProviderStatus[]> | null = null;
      const headStart = setTimeout(() => {
        started = deps.providers();
        started.catch(() => {});
      }, deps.headStartMs ?? 2000);
      const answer = await askScript();
      clearTimeout(headStart);
      if (answer.ok && answer.langdockOnly) {
        return langdockView({
          state: answer.configured ? "ready" : "no_key",
          publicAddress: answer.baseUrl === null || answer.baseUrl.startsWith(PUBLIC_ADDRESS),
          region: answer.region,
          model: answer.model,
          smallModel: answer.smallModel,
        });
      }
      // The script is there but gave no usable answer. The command that the
      // daemon uses for Claude still tells whether this is a Langdock account.
      if (!answer.ok && answer.error !== "script_missing" && (await claudeRunsThroughLangdock())) {
        return langdockView({ state: "unavailable", publicAddress: true, region: null, model: null, smallModel: null });
      }
      return { providers: await (started ?? deps.providers()), langdock: null };
    },
    forget() {
      cached = null;
    },
  };
}
