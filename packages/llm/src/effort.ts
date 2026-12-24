export type Effort = 'low' | 'medium' | 'high';

const HARD =
  /\b(think (hard|carefully|deeply|it through)|step[- ]by[- ]step reasoning|in depth|in detail|thorough(ly)?|analy[sz]e|architect\w*|debug|refactor|prove|derive|optimi[sz]e|strategy|trade-?offs?|root cause|critique|evaluate)\b/i;
const MEDIUM =
  /\b(compare|plan|decide|choose|recommend|suggest|should i|which (one )?is (better|best)|best way|pros and cons|why|how (do|does|did|can|should|would)|explain|summari[sz]e|review|write|draft|design|create|make (me )?an?|prepare|calculate|estimate|itinerary|budget|difference between|what if)\b/i;
/** "What time is it", "next", "set a timer": quick even when a word above appears. */
const QUICK = /^(what('?s| is) the (time|date|weather)|next|back|repeat|again|yes|no|ok(ay)?|stop|go on|continue|thanks?|thank you|hi|hello|set |remind |play |open |close |show me |turn |remove )/i;

const LEVELS: Effort[] = ['low', 'medium', 'high'];
export const atLeast = (a: Effort, b: Effort): Effort => LEVELS[Math.max(LEVELS.indexOf(a), LEVELS.indexOf(b))]!;

/**
 * How long the model may think, chosen in code because asking a model first
 * would cost more time than it saves. Thinking harder roughly doubles the wait.
 */
export function chooseEffort(text: string): Effort {
  const words = text.trim().split(/\s+/).length;
  if (HARD.test(text)) return 'high';
  if (words > 120) return 'high';
  if (QUICK.test(text.trim()) && words < 16) return 'low';
  // Several wishes at once ("under 1 lakh, from Delhi, in April") need weighing up.
  const limits = (text.match(/\b(under|within|at most|at least|only|but|without|except|budget|from|between|before|after)\b|\d+/gi) ?? []).length;
  if (MEDIUM.test(text)) return limits >= 5 || words > 60 ? 'high' : words > 5 ? 'medium' : 'low';
  return words > 40 || limits >= 4 ? 'medium' : 'low';
}
