// Enforces the repo rules from CLAUDE.md that tsc and esbuild cannot: no em dashes anywhere, no emojis.
// Scans every file tracked by git and prints each offending line. Usage: node tools/check-rules.mjs
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const SKIP = /(^|\/)package-lock\.json$|\.(png|icns|ico|jpg|jpeg|gif|webp|woff2?|ttf|otf)$/i;
const RULES = [
  { name: "em dash", re: /\u2014/ },
  { name: "emoji", re: /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B50}\u{2B55}\u{FE0F}]/u },
];

const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter((f) => f && !SKIP.test(f));
let failures = 0;
for (const file of files) {
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, i) => {
    for (const rule of RULES) {
      if (!rule.re.test(line)) continue;
      failures++;
      // GitHub Actions turns this format into an inline annotation on the pull request.
      const msg = `${rule.name} is not allowed (see Rules in CLAUDE.md)`;
      console.log(process.env.GITHUB_ACTIONS ? `::error file=${file},line=${i + 1}::${msg}` : `${file}:${i + 1}: ${msg}`);
    }
  });
}
console.log(failures ? `${failures} rule violation(s) in ${files.length} files` : `ok, ${files.length} files clean`);
process.exit(failures ? 1 : 0);
