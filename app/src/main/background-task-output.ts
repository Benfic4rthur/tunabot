const HEADER = /^\s*Subject: Background task [^\n]*\nTask ID: /u;
const SENTENCE = /^\p{Lu}[\p{L}\p{N}]*(?:[ ,]+\S+){5,}/u;
const PORTUGUESE = /(?<!\p{L})(?:de|da|dos|das|que|para|com|em|vou|uma|não|os)(?!\p{L})/giu;

export const BACKGROUND_TASK_DONE = "Um comando em segundo plano terminou. Conferindo o resultado.";

function isAgentSentence(paragraph: string): boolean {
  return SENTENCE.test(paragraph) && (paragraph.match(PORTUGUESE)?.length ?? 0) >= 2;
}

// Antigravity puts the raw output of a finished command at the start of its own message.
export function hideBackgroundTaskOutput(text: string): string {
  if (!HEADER.test(text)) return text;
  const paragraphs = text.split(/\n{2,}/u);
  const start = paragraphs.findIndex(isAgentSentence);
  return start < 0 ? BACKGROUND_TASK_DONE : paragraphs.slice(start).join("\n\n");
}
