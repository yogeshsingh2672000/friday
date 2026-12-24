import { defineTool, z, type AnyToolDefinition } from '@friday/llm';
import { JsonStore } from './json-store.js';

interface Answer {
  question: string;
  correct: boolean;
  note?: string;
  at: number;
}
type Topics = Record<string, Answer[]>;

interface Course {
  topic: string;
  goal: string;
  lessons: Array<{ title: string; doneAt?: number; notes?: string }>;
}

/** Courses that continue on another day. */
export function buildCourseTools(file: string): AnyToolDefinition[] {
  const store = new JsonStore<{ courses: Course[] }>(file, { courses: [] });
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  const next = (c: Course) => c.lessons.findIndex((l) => !l.doneAt);
  const view = (c: Course) => ({
    topic: c.topic, goal: c.goal, done: c.lessons.filter((l) => l.doneAt).length, of: c.lessons.length,
    nextLesson: next(c) < 0 ? 'finished' : `${next(c) + 1}. ${c.lessons[next(c)]!.title}`,
    lessons: c.lessons.map((l, i) => `${i + 1}. ${l.title}${l.doneAt ? ` (done${l.notes ? `: ${l.notes}` : ''})` : ''}`),
  });
  return [
    defineTool({
      name: 'course_plan',
      description: 'Save a course the user wants to follow over several days, as a list of short lessons.',
      tags: ['learn'],
      effect: 'friday',
      input: z.object({
        topic: z.string().min(2).max(80), goal: z.string().max(300),
        lessons: z.array(z.string().max(120)).min(2).max(30),
      }),
      run: async ({ topic, goal, lessons }) => {
        const course = { topic, goal, lessons: lessons.map((title) => ({ title })) };
        store.save({ courses: [...store.value.courses.filter((c) => !same(c.topic, topic)), course].slice(-20) });
        return view(course);
      },
    }),
    defineTool({
      name: 'course_progress',
      description: 'The courses of the user: which lessons are done and what comes next. Check it before teaching.',
      tags: ['learn'],
      effect: 'read',
      input: z.object({}),
      run: async () => store.value.courses.map(view),
    }),
    defineTool({
      name: 'course_lesson_done',
      description: 'Mark a lesson as finished, with what the user found hard.',
      tags: ['learn'],
      effect: 'friday',
      input: z.object({ topic: z.string(), lesson: z.number().int().min(1), notes: z.string().max(300).optional() }),
      run: async ({ topic, lesson, notes }) => {
        const course = store.value.courses.find((c) => same(c.topic, topic));
        const item = course?.lessons[lesson - 1];
        if (!course || !item) throw new Error('There is no such lesson. Call course_progress.');
        item.doneAt = Date.now();
        if (notes) item.notes = notes;
        store.save();
        return view(course);
      },
    }),
  ];
}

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
