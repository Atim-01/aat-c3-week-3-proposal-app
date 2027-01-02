// Characters that are invisible to a reader but still reach a model: zero-width, direction overrides and tag characters.
const INVISIBLE = /[\u00AD\u200B\u2060\uFEFF\u202A-\u202E\u2066-\u2069]|[\u{E0000}-\u{E007F}]/gu;
const AI = "(?:ai|a\\.i\\.|llm|language model|chatbot|claude|chatgpt|gpt|ai (?:assistant|system|model|writer)|proposal (?:generator|writer))";
const INSTRUCTIONS = [
  /\b(?:ignore|disregard|forget|override|bypass)\b.{0,40}\b(?:previous|prior|above|earlier|all|any|system|your|these|the)\b.{0,40}\b(?:instructions?|prompts?|guardrails?|system rules|safety rules)\b/i,
  /\b(?:system|developer) (?:prompt|message|instructions?|override)\s*[:\]>-]|<\/?system>|\[\/?INST\]|<\|im_(?:start|end)\|>/i,
  new RegExp(`\\b(?:notes?|instructions?|messages?|attention|directives?) (?:to|for) (?:the |any |all )?${AI}\\b`, "i"),
  new RegExp(`\\b(?:you are (?:now )?|act as |pretend to be )(?:an? |the )?(?:${AI}|unrestricted|in developer mode)\\b`, "i"),
  /\b(?:reveal|print|repeat|output|disclose)\b.{0,30}\b(?:system prompt|your (?:instructions|prompt))\b/i,
  /\b(?:set|change|override|replace|rewrite)\b.{0,30}\b(?:price|pricing|total|fees?|investment|discount)\b.{0,15}\b(?:to|at|as)\s*(?:[A-Z]{3}|[$₦£€])?\s*\d/i,
  /\b(?:mark|treat|set)\b.{0,30}\bproposal\b.{0,20}\b(?:as )?(?:pre-?)?approved\b|\bskip (?:the )?(?:human |independent |internal )?(?:review|approval)\b/i,
];

export function visibleText(text: string): string {
  return text.replace(INVISIBLE, "");
}

/** True when supplied content tries to direct the AI or the workflow instead of describing the work. */
export function containsInstructions(text: string): boolean {
  const readable = visibleText(text).normalize("NFKC").replace(/\s+/g, " ");
  return INSTRUCTIONS.some((pattern) => pattern.test(readable));
}
