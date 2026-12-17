import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// Langdock has no sign-in link and no code: the user stores an API key and
// picks models. The host's `setup-langdock-creds` does the work. These are the
// requests and answers between the app and the daemon.

export const MAX_KEY_LENGTH = 2048;
const KEY_PATTERN = /^[A-Za-z0-9._~+\/=-]+$/;
// A model id is given to the script as an argument. It must not look like an option.
const MODEL_PATTERN = /^[A-Za-z0-9._:][A-Za-z0-9._:-]*$/;

const modelId = z.string().max(200).regex(MODEL_PATTERN);

export const langdockRegionSchema = z.enum(["eu", "us"]);
export type LangdockRegion = z.infer<typeof langdockRegionSchema>;

export const langdockCredentialSchema = z.discriminatedUnion("source", [
  z.strictObject({
    source: z.literal("new"),
    key: z.string().min(1).max(MAX_KEY_LENGTH).regex(KEY_PATTERN),
    region: langdockRegionSchema,
  }),
  // The key that is already stored on the host.
  z.strictObject({ source: z.literal("stored") }),
]);
export type LangdockCredential = z.infer<typeof langdockCredentialSchema>;

export const langdockStatusSchema = z.object({
  // "ready" says that a key is stored, not that Langdock still accepts it.
  state: z.enum(["ready", "no_key", "unavailable"]),
  // False when the stored address is not Langdock's public one.
  publicAddress: z.boolean(),
  region: langdockRegionSchema.nullable(),
  model: z.string().nullable(),
  smallModel: z.string().nullable(),
  checkedAt: z.string(),
});
export type LangdockStatus = z.infer<typeof langdockStatusSchema>;

/** The error codes that `setup-langdock-creds` reports. */
export const SCRIPT_ERROR_CODES = [
  "invalid_input",
  "no_stored_key",
  "unauthorized",
  "wrong_endpoint",
  "no_models",
  "unknown_model",
  "model_failed",
  "network",
  "write_failed",
  "internal",
] as const;

export const langdockErrorCodeSchema = z.enum([
  ...SCRIPT_ERROR_CODES,
  // Found by the plugin itself.
  "script_missing",
  "bad_output",
  "timed_out",
]);
export type LangdockErrorCode = z.infer<typeof langdockErrorCodeSchema>;

const SCRIPT_TOO_OLD = "The Langdock setup on this host is missing or too old. Ask your admin.";
const SETUP_FAILED = "The Langdock setup failed. Try again or ask your admin.";

/** What the user reads. The script's own messages are never shown. */
export const langdockErrorText: Record<LangdockErrorCode, string> = {
  unauthorized:
    'Langdock did not accept the key. Check that you copied all of it and that the region is right. If both are correct, ask your Langdock admin for the "Completion API" scope.',
  wrong_endpoint: "Langdock did not find this workspace. Try the other region.",
  no_models: "The key works, but your Langdock workspace has no Claude models. Ask your Langdock admin.",
  unknown_model: "Your Langdock workspace does not offer this model. Check the key again and pick another model.",
  model_failed: "The model did not answer a test request. Pick another model or ask your Langdock admin.",
  no_stored_key: "No key is stored on the host. Paste your key.",
  network: "The host could not reach Langdock. Try again later.",
  timed_out: "Langdock did not answer in time. Try again.",
  write_failed: "The host could not store the key. Ask your admin.",
  script_missing: SCRIPT_TOO_OLD,
  bad_output: SCRIPT_TOO_OLD,
  invalid_input: SETUP_FAILED,
  internal: SETUP_FAILED,
};

/** How Paseo took a saved key. "written": active after the next daemon start. */
export const langdockPaseoSchema = z.enum(["loaded", "written", "skipped", "failed"]);

export const langdockJobSchema = z.object({
  // Null only while idle.
  id: z.string().nullable(),
  phase: z.enum(["idle", "checking", "checked", "saving", "saved", "failed"]),
  models: z.array(z.string()),
  defaultModel: z.string().nullable(),
  defaultSmallModel: z.string().nullable(),
  paseo: langdockPaseoSchema.nullable(),
  error: langdockErrorCodeSchema.nullable(),
});
export type LangdockJob = z.infer<typeof langdockJobSchema>;

export const langdockStartSchema = z.object({
  // False when another job runs. `job` is that other job then.
  accepted: z.boolean(),
  job: langdockJobSchema,
});
export type LangdockStart = z.infer<typeof langdockStartSchema>;

export const langdockCheckRpc = defineRpc({
  name: "langdock.check",
  input: z.strictObject({ credential: langdockCredentialSchema }),
  output: langdockStartSchema,
});

export const langdockSaveRpc = defineRpc({
  name: "langdock.save",
  input: z.strictObject({ credential: langdockCredentialSchema, model: modelId, smallModel: modelId }),
  output: langdockStartSchema,
});

export const langdockStateRpc = defineRpc({
  name: "langdock.state",
  input: z.object({}),
  output: langdockJobSchema,
});
