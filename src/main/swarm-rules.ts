// Which tool calls need the user's OK while a swarm is on. Kept apart from the hook so it can be tested.
const OPTS = String.raw`(?:\s+(?:-[Cc]\s*(?:"[^"]*"|'[^']*'|\S+)|--(?:git-dir|work-tree|namespace)[= ]\S+|-\S+))*`;
const START = String.raw`(?:^|[\s;&|(){}` + "`" + String.raw`"'=/])`;
const GIT = new RegExp(`${START}git${OPTS}\\s+(commit|merge|push|rebase|cherry-pick|revert|am|pull|tag|update-ref|commit-tree|send-pack|stash|reset|checkout\\s+-[bB]|switch\\s+-[cC]|branch\\s+-?[A-Za-z])(?![\\w-])`);
const PUBLISH = new RegExp(`${START}(?:(?:npm|pnpm|yarn|bun|cargo|gem|poetry|twine)\\s+(?:\\S+\\s+)?(?:publish|upload)|gh\\s+(?:pr\\s+(?:create|merge)|release|repo\\s+(?:create|delete))|vercel\\s+(?:deploy|--prod)|netlify\\s+deploy|firebase\\s+deploy|wrangler\\s+deploy|fly\\s+deploy)(?![\\w-])`);

export function blocked(lock: { role: "lead" | "worker"; root: string }, tool: string, input: any, resolve: (p: string) => string): string | null {
  const instead = lock.role === "lead"
    ? "Only the user can allow this. When the work is ready, call swarm_request_commit and they decide. Do not look for a way around it."
    : "Leave your changes uncommitted in this folder and call report when you are done. Relay collects them. Do not look for a way around it.";
  if (tool === "Bash") {
    const cmd = String(input.command || "").replace(/\\\n/g, " ");
    const g = GIT.exec(cmd);
    if (g) return `Relay blocked "git ${g[1].replace(/\s+/g, " ")}". ${instead}`;
    if (PUBLISH.test(cmd)) return `Relay blocked publishing. ${instead}`;
    return null;
  }
  const file = String(input.file_path || input.notebook_path || "");
  if (lock.role === "lead" && file) {
    const abs = resolve(file);
    if (abs === lock.root || abs.startsWith(lock.root + "/"))
      return "Relay blocked this edit. While a swarm is on, the user's own checkout stays as it is. Send the change to a worker with swarm_message or swarm_spawn, or edit the test copy that swarm_combine gave you.";
  }
  return null;
}
