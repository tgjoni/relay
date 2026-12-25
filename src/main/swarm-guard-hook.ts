// Runs as a Claude Code PreToolUse hook while a swarm is on (see swarm-guard.ts). Exit code 2 refuses the call and
// hands stderr to the agent as the reason.
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { blocked } from "./swarm-rules";

try {
  const lock = JSON.parse(readFileSync(process.argv[2], "utf8")) as { role: "lead" | "worker"; root: string };
  const call = JSON.parse(readFileSync(0, "utf8"));
  const why = blocked(lock, call.tool_name, call.tool_input || {}, (p) => path.resolve(call.cwd || "/", p));
  if (why) {
    process.stderr.write(why);
    process.exit(2);
  }
} catch (e) {
  // A lock that cannot be read counts as locked.
  process.stderr.write(`Relay could not check this call: ${(e as Error).message}`);
  process.exit(2);
}
