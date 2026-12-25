// The ask_user tool: an agent's questions arrive as a card with options instead of numbered prose. The tool returns at
// once and the agent ends its turn; the answers go back as the user's next message. Nothing is kept in main: the card
// is read from the tool call in the transcript (views/ask.ts). No node imports here, the renderer uses this file too.
export type AskOption = { label: string; detail?: string };
export type AskQuestion = { header: string; question: string; why?: string; options: AskOption[]; pick?: number };

const str = (description: string) => ({ type: "string", description });
export const ASK_TOOL = {
  name: "ask_user",
  description:
    "Ask the user one to four questions you cannot settle yourself. They show as a card with options the user picks with one key each, or answers in their own words. " +
    "Call it last, after saying in your reply what you found; then end your turn without repeating the questions. The answers arrive as the user's next message.",
  inputSchema: {
    type: "object",
    properties: {
      questions: {
        type: "array",
        minItems: 1,
        maxItems: 4,
        items: {
          type: "object",
          properties: {
            header: str("One to three words naming the decision, like Folder names"),
            question: str("The question, one plain sentence"),
            why: str("What depends on it, one sentence. Leave out when obvious."),
            options: {
              type: "array",
              minItems: 2,
              maxItems: 4,
              items: { type: "object", properties: { label: str("A few words"), detail: str("What happens if they choose it") }, required: ["label"] },
            },
            pick: { type: "integer", description: "The option you would choose, counting from 1" },
          },
          required: ["header", "question", "options"],
        },
      },
    },
    required: ["questions"],
  },
};
export const ASK_PROMPT =
  "QUESTIONS. When you need the user to decide or answer something before you can go on, and especially when you have more than one question, ask with the ask_user tool instead of writing the questions in your reply. " +
  "Give each question two to four concrete options and mark your pick. Say what you found in your reply, call ask_user last, and end your turn; the answers arrive as the user's next message. " +
  "Do not use it for an offer to continue that needs no decision, and while workers are on use swarm_ask_user instead.";

const one = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
// What a tool call asked, cleaned up. Empty when it holds no usable question.
export function readAsk(input: any): AskQuestion[] {
  const out: AskQuestion[] = [];
  for (const q of Array.isArray(input?.questions) ? input.questions.slice(0, 4) : []) {
    const question = one(q?.question, 300);
    const options: AskOption[] = (Array.isArray(q?.options) ? q.options : [])
      .slice(0, 4)
      .map((o: any) => ({ label: one(typeof o === "string" ? o : o?.label, 80), detail: one(o?.detail, 240) || undefined }))
      .filter((o: AskOption) => o.label);
    if (!question || options.length < 2) continue;
    const pick = Number(q?.pick);
    out.push({ header: one(q?.header, 40) || `Question ${out.length + 1}`, question, why: one(q?.why, 300) || undefined, options, pick: pick >= 1 && pick <= options.length ? pick - 1 : undefined });
  }
  return out;
}
