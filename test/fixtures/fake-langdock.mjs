// A stand-in for setup-langdock-creds, used by the tests. It needs no account
// and no network. It records how it was called and prints what it is told to.
import { writeFileSync } from "node:fs";

const env = process.env;
if (env.FAKE_PID_FILE) writeFileSync(env.FAKE_PID_FILE, String(process.pid));

let input = "";
for await (const chunk of process.stdin) input += chunk;
if (env.FAKE_LD_RECORD) writeFileSync(env.FAKE_LD_RECORD, JSON.stringify({ args: process.argv.slice(2), input }));

await new Promise((resolve) => setTimeout(resolve, Number(env.FAKE_LD_DELAY ?? 0)));
process.stderr.write(env.FAKE_LD_ERR ?? "");
process.stdout.write(env.FAKE_LD_OUT ?? "");
process.exitCode = Number(env.FAKE_LD_EXIT ?? 0);
