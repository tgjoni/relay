// What a swarm is, shared by main (which owns it) and the renderer (which draws it).
// A swarm belongs to one conversation. Its lead is that conversation's agent; its workers each build in their own copy
// of the project. In a "builds" swarm there is no lead: several models build the same request and the user keeps one.
// In a "research" swarm the workers only read, in the project folder itself, so it needs no git repository and ends with
// the lead's answer instead of a commit. A research swarm with a panel has no lead either: see swarm-panel.ts.
export type WorkerState = "queued" | "building" | "waiting" | "reviewing" | "fixing" | "ready" | "stuck" | "failed" | "stopped" | "paused";
export type FileChange = { path: string; add: number; del: number };
export type CheckResult = { cmd: string; ok: boolean; secs: number; output?: string };
export type WorkerView = {
  id: string;
  title: string;
  task: string;
  model: string;
  provider: "claude" | "cursor";
  state: WorkerState;
  now: string;
  steps: string[];
  started: number;
  ended?: number;
  tries: number;
  sentBack: number;
  problems: string[];
  report?: string;
  reviewed?: "ok" | "skipped";
  checks: CheckResult[];
  files: FileChange[];
  hasPage: boolean;
  shot?: string; noShot?: boolean;
  error?: string;
  after: string[];
  // Panel only: the worker that writes the summary, as opposed to one of the researchers.
  role?: "summary";
};
export type AskOption = { label: string; detail?: string; agent?: string; shot?: string; hasPage?: boolean };
export type Ask = { id: string; question: string; why?: string; options: AskOption[]; pick?: number; at: number; answer?: string };
export type Decided = { id: string; text: string; by: string };
export type ApprovalView = {
  state: "open" | "later" | "working" | "done";
  message: string;
  summary?: string;
  checks: CheckResult[];
  files: FileChange[];
  hasPage: boolean;
  shot?: string;
  moved?: string;
  error?: string;
  working?: string;
};
export type DoneView = { how: "merge" | "branch"; branch: string; commit: string; canUndo: boolean; canPush: boolean; pushed?: boolean; busy?: string; error?: string; at: number };
// A research swarm the user started from Compare: Relay runs the rounds itself and no lead is involved.
// by: the model picked at random to write the summary. file: the page with the summary and every report.
export type PanelView = { question: string; stage: "first" | "check" | "summary" | "done"; by?: string; summarized: boolean; file?: string; error?: string };
export type SwarmView = {
  id: string;
  kind: "lead" | "builds" | "research";
  taskId: string;
  conv: string;
  title: string;
  branch: string;
  status: "active" | "done" | "closed";
  startedAt: number;
  workers: WorkerView[];
  asks: Ask[];
  decided: Decided[];
  approval?: ApprovalView;
  done?: DoneView;
  // Builds only: which one Relay's reviewer would keep, and why. kept: the user's choice.
  best?: { id: string; why: string };
  kept?: string;
  leftOut: number;
  panel?: PanelView;
};
