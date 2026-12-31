const SELF_TALK =
  /\b(?:wait[:,]|actually,|let me|let's|I (?:should|must|can)(?:n't|not| not)?\b|can I|maybe I|(?:instructions?|prompt|system) says?)/giu;
const ENGLISH = /(?<!\p{L})(?:the|is|to|if|or|and|of|that|this|with|when|nothing|not|it|there|for|but)(?!\p{L})/giu;
const PORTUGUESE = /(?<!\p{L})(?:de|da|do|dos|das|que|para|com|em|uma|um|não|os|as|e|o|no|na)(?!\p{L})/giu;

export const AGENT_WAITING = "Trabalho em andamento. Aguardando o próximo resultado.";

function isSelfTalk(paragraph: string): boolean {
  const own = paragraph.replace(/"[^"]*"/gu, "");
  const count = (pattern: RegExp) => own.match(pattern)?.length ?? 0;
  return count(SELF_TALK) >= 2 && count(ENGLISH) > count(PORTUGUESE) * 2;
}

/** Drops the paragraphs where the model argues with itself in English instead of reporting to the user. */
export function hideLeakedReasoning(text: string): string {
  const paragraphs = text.split(/\n{2,}/u);
  const kept = paragraphs.filter((paragraph) => !isSelfTalk(paragraph));
  return kept.length === paragraphs.length ? text : kept.join("\n\n").trim();
}
