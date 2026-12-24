import { defineTool, z, type AnyToolDefinition } from '@friday/llm';
import { JsonStore } from './json-store.js';

interface Answer {
  question: string;
  correct: boolean;
  note?: string;
  at: number;
}
type Topics = Record<string, Answer[]>;

/** Progress of quizzes and interview practice. */
export function buildLearningTools(file: string): AnyToolDefinition[] {
  const store = new JsonStore<Topics>(file, {});
  const key = (topic: string) => topic.trim().toLowerCase();
  const sum = (topic: string, answers: Answer[]) => ({
    topic,
    asked: answers.length,
    correct: answers.filter((a) => a.correct).length,
    lastTenCorrect: answers.slice(-10).filter((a) => a.correct).length,
    lastPractised: new Date(answers.at(-1)!.at).toDateString(),
    toRepeat: answers
      .filter((a, i) => !a.correct && !answers.slice(i + 1).some((b) => b.question === a.question && b.correct))
      .slice(-6)
      .map((a) => ({ question: a.question, note: a.note })),
  });
  return [
    defineTool({
      name: 'practice_record',
      description: 'In a quiz or interview practice, record each answer the user gives, right after judging it.',
      tags: ['learn'],
      effect: 'friday',
      input: z.object({
        topic: z.string().min(2).max(60).describe('Same words every time, e.g. "sql interview"'),
        question: z.string().max(300),
        correct: z.boolean(),
        note: z.string().max(300).optional().describe('What to improve'),
      }),
      run: async ({ topic, ...answer }) => {
        const answers = [...(Object.hasOwn(store.value, key(topic)) ? store.value[key(topic)]! : []), { ...answer, at: Date.now() }].slice(-300);
        store.save({ ...store.value, [key(topic)]: answers });
        return { asked: answers.length, correct: answers.filter((a) => a.correct).length };
      },
    }),
    defineTool({
      name: 'practice_progress',
      description: 'How the user is doing in their quizzes and interview practice, and which questions to repeat. Check it when a practice session starts.',
      tags: ['learn'],
      effect: 'read',
      input: z.object({}),
      run: async () => Object.entries(store.value).filter(([, a]) => a.length > 0).map(([t, a]) => sum(t, a)),
    }),
  ];
}
