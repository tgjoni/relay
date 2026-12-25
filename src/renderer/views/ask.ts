// The card for questions an agent asks with ask_user (src/main/ask.ts): every question in view above the composer,
// one open at a time, a number key per option. The answers go back as one ordinary message, so nothing here is kept
// anywhere: the card is rebuilt from the tool call whenever the conversation is replayed.
import { esc } from "../types";
import type { AskQuestion } from "../../main/ask";

export type Ask = { id: string; questions: AskQuestion[] };
// An option by its place in the list, or the user's own words.
type Answer = number | string;

const CHECK = `<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.2 5 8.6l4.5-5"/></svg>`;

// What the agent reads: one line per question, named by its header. A lone question needs no name.
export function askMessage(questions: AskQuestion[], answers: (Answer | undefined)[]): string {
  const say = (q: AskQuestion, a: Answer | undefined) => (a === undefined ? "no answer" : typeof a === "number" ? q.options[a].label : a);
  if (questions.length === 1) return say(questions[0], answers[0]);
  return questions.map((q, i) => `${q.header}: ${say(q, answers[i])}`).join("\n");
}

// What stays in the conversation once the card is gone: the questions, so the answers below them still make sense.
export function askRecord(questions: AskQuestion[]): HTMLElement {
  const el = document.createElement("div");
  el.className = "ask-log";
  el.innerHTML = `<span>${questions.length === 1 ? "Asked you" : `Asked you ${questions.length} questions`}</span><ol>${questions.map((q) => `<li><b>${esc(q.header)}</b>${esc(q.question)}</li>`).join("")}</ol>`;
  return el;
}

export class AskCard {
  readonly el = document.createElement("div");
  private ask: Ask | null = null;
  private answers: (Answer | undefined)[] = [];
  // The question that shows its options, or -1 when all are folded.
  private open = 0;
  // The question being answered in the user's own words, and what is typed so far.
  private writing = -1;
  private draft = "";

  // send takes the finished message; own hands a lone question over to the composer.
  constructor(private send: (text: string) => void, private own: () => void) {
    this.el.className = "askc";
    this.el.hidden = true;
    this.el.addEventListener("click", (e) => {
      const b = (e.target as Element).closest<HTMLElement>("[data-act]");
      if (b) this.act(b.dataset.act!, Number(b.dataset.q ?? this.open), Number(b.dataset.a));
    });
    this.el.addEventListener("input", (e) => {
      const t = e.target as HTMLTextAreaElement;
      if (!t.classList.contains("askc-own")) return;
      this.draft = t.value;
      t.style.height = "auto";
      t.style.height = `${t.scrollHeight + 2}px`;
    });
    this.el.addEventListener("keydown", (e) => this.key(e));
  }
  // Shows the card for a question, or hides it. Answers given so far stay while the same question is up.
  show(ask: Ask | null) {
    if (ask?.id === this.ask?.id) return;
    this.ask = ask;
    this.answers = [];
    this.open = 0;
    this.writing = -1;
    this.draft = "";
    this.render();
  }
  get shown() {
    return !!this.ask;
  }
  focus(): boolean {
    const c = this.el.querySelector<HTMLElement>(".askc-card");
    c?.focus();
    c?.scrollIntoView({ block: "nearest" });
    return !!c;
  }
  private get count() {
    return this.answers.filter((a) => a !== undefined).length;
  }
  private key(e: KeyboardEvent) {
    const ask = this.ask;
    if (!ask || e.altKey || e.isComposing) return;
    const done = (fn: () => void) => (e.preventDefault(), e.stopPropagation(), fn());
    if ((e.target as Element).tagName === "TEXTAREA") {
      // In your own words: Enter keeps the answer, Shift Enter is a new line, Escape goes back to the options.
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) return done(() => (this.keepOwn(), this.finish()));
      if (e.key === "Enter" && !e.shiftKey) return done(() => this.keepOwn());
      if (e.key === "Escape") return done(() => ((this.writing = -1), (this.draft = ""), this.render(true)));
      return;
    }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) return done(() => this.finish());
    if (e.metaKey || e.ctrlKey) return;
    // A button that has the keyboard keeps Enter and Space for itself.
    if (e.key === "Enter" && (e.target as Element).tagName !== "BUTTON") return done(() => this.finish());
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const n = ask.questions.length;
      if (n < 2) return;
      return done(() => {
        this.open = this.open < 0 ? (e.key === "ArrowDown" ? 0 : n - 1) : (this.open + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
        this.render(true);
      });
    }
    const b = this.el.querySelector<HTMLElement>(`[data-key="${CSS.escape(e.key)}"]`);
    // The card takes the keyboard by itself when it appears, so a number key alone never sends: on a lone question it
    // marks the option and Enter sends it. A click on the option is deliberate and sends at once.
    if (b) return done(() => (ask.questions.length === 1 && b.dataset.act === "pick" ? ((this.answers[0] = Number(b.dataset.a)), this.render(true)) : b.click()));
    // Anything else typed at the card is the start of an answer in the user's own words: the composer takes it.
    if (e.key.length === 1 && e.key !== " " && (e.target as Element).tagName !== "BUTTON") this.own();
  }
  private act(act: string, q: number, a: number) {
    const ask = this.ask;
    if (!ask) return;
    if (act === "send") return this.finish();
    if (act === "open") {
      // Words left in the field are kept as that question's answer.
      if (this.writing >= 0 && this.draft.trim()) this.answers[this.writing] = this.draft.trim();
      this.writing = -1;
      this.draft = "";
      this.open = q;
    } else if (act === "pick") {
      this.answers[q] = a;
      if (ask.questions.length === 1) return this.finish();
      this.next(q);
    } else if (act === "own") {
      if (ask.questions.length === 1) return this.own();
      const was = this.answers[q];
      this.writing = q;
      this.draft = typeof was === "string" ? was : "";
    }
    this.render(true);
  }
  private keepOwn() {
    const q = this.writing;
    const text = this.draft.trim();
    this.writing = -1;
    this.draft = "";
    if (q < 0) return;
    if (text) {
      this.answers[q] = text;
      this.next(q);
    }
    this.render(true);
  }
  // Opens the next question that has no answer yet, or folds everything when none is left.
  private next(from: number) {
    const n = this.ask!.questions.length;
    this.writing = -1;
    this.open = -1;
    for (let k = 1; k <= n; k++) {
      const i = (from + k) % n;
      if (this.answers[i] === undefined) return void (this.open = i);
    }
  }
  private finish() {
    const ask = this.ask;
    if (!ask) return;
    // Words still in the field count as the answer.
    if (this.writing >= 0 && this.draft.trim()) this.answers[this.writing] = this.draft.trim();
    if (!this.count) return;
    this.send(askMessage(ask.questions, this.answers));
  }
  private options(q: AskQuestion, i: number): string {
    const a = this.answers[i];
    const opts = q.options
      .map((o, k) => `<button type="button" class="askc-opt${a === k ? " sel" : ""}" data-act="pick" data-q="${i}" data-a="${k}" data-key="${k + 1}"><kbd>${k + 1}</kbd><span><b>${esc(o.label)}</b>${o.detail ? `<small>${esc(o.detail)}</small>` : ""}</span>${q.pick === k ? `<span class="crew-pick">My pick</span>` : ""}</button>`)
      .join("");
    const n = q.options.length + 1;
    const own =
      this.writing === i
        ? `<div class="askc-opt sel"><kbd>${n}</kbd><textarea class="askc-own" rows="1" placeholder="Your answer" aria-label="Your answer to: ${esc(q.question)}">${esc(this.draft)}</textarea></div>`
        : `<button type="button" class="askc-opt${typeof a === "string" ? " sel" : ""}" data-act="own" data-q="${i}" data-key="${n}"><kbd>${n}</kbd><span><b>${typeof a === "string" ? esc(a) : "Something else"}</b><small>${typeof a === "string" ? "Your own words. Pick to change." : "Say it in your own words."}</small></span></button>`;
    return opts + own;
  }
  private render(focus = false) {
    const ask = this.ask;
    this.el.hidden = !ask;
    if (!ask) return void (this.el.innerHTML = "");
    const qs = ask.questions;
    if (qs.length === 1) {
      const q = qs[0];
      this.el.innerHTML = `<div class="askc-card one" tabindex="-1" role="group" aria-label="Question"><div class="askc-head"><span class="crew-dot need"></span><div class="askc-t"><b>${esc(q.question)}</b>${q.why ? `<small>${esc(q.why)}</small>` : ""}</div></div>${this.options(q, 0)}<div class="askc-foot"><span class="askc-keys"><span><b>1-${q.options.length + 1}</b>pick</span><span><b>Enter</b>send</span></span><span class="grow"></span><button type="button" class="crew-btn main" data-act="send"${this.count ? "" : " disabled"}>Send</button></div></div>`;
    } else {
      const n = this.count;
      const rows = qs
        .map((q, i) => {
          const a = this.answers[i];
          if (i === this.open || i === this.writing)
            return `<div class="askc-q open"><div class="askc-qh"><span class="askc-n on">${i + 1}</span><div class="askc-t"><b>${esc(q.question)}</b>${q.why ? `<small>${esc(q.why)}</small>` : ""}</div></div>${this.options(q, i)}</div>`;
          if (a !== undefined)
            return `<button type="button" class="askc-q done" data-act="open" data-q="${i}"${this.open < 0 ? ` data-key="${i + 1}"` : ""}><span class="askc-n ok">${CHECK}</span><span class="askc-t"><small>${esc(q.header)}</small><span>${esc(typeof a === "number" ? q.options[a].label : a)}</span></span><span class="askc-link">Change</span></button>`;
          return `<button type="button" class="askc-q todo" data-act="open" data-q="${i}"${this.open < 0 ? ` data-key="${i + 1}"` : ""}><span class="askc-n">${i + 1}</span><span class="askc-t"><b>${esc(q.question)}</b></span></button>`;
        })
        .join("");
      const pips = qs.map((_, i) => `<i class="${this.answers[i] !== undefined ? "ok" : i === this.open ? "on" : ""}"></i>`).join("");
      const keys =
        this.writing >= 0
          ? `<span><b>Enter</b>keep</span><span><b>Esc</b>back</span><span><b>Cmd Enter</b>send</span>`
          : `${this.open < 0 ? `<span><b>1-${qs.length}</b>reopen</span>` : `<span><b>1-${qs[this.open].options.length + 1}</b>pick</span><span><b>Up Down</b>move</span>`}<span><b>Enter</b>send</span>`;
      const label = n === qs.length || !n ? "Send answers" : `Send ${n} ${n === 1 ? "answer" : "answers"}`;
      this.el.innerHTML =
        `<div class="askc-card" tabindex="-1" role="group" aria-label="${qs.length} questions">` +
        `<div class="askc-head"><span class="crew-dot need"></span><b>${qs.length} questions</b><span>${n ? (n === qs.length ? "all answered" : `${n} answered`) : "none answered"}</span><span class="grow"></span><span class="askc-pips">${pips}</span></div>` +
        `${rows}<div class="askc-foot"><span class="askc-keys">${keys}</span><span class="grow"></span><button type="button" class="crew-btn main" data-act="send"${n ? "" : " disabled"}>${label}</button></div></div>`;
    }
    if (!focus) return;
    // A long card scrolls inside itself; the question being answered stays in view.
    this.el.querySelector(".askc-q.open")?.scrollIntoView({ block: "nearest" });
    const field = this.el.querySelector<HTMLTextAreaElement>(".askc-own");
    if (field) {
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
      field.style.height = `${field.scrollHeight + 2}px`;
    } else this.el.querySelector<HTMLElement>(".askc-card")?.focus();
  }
}
