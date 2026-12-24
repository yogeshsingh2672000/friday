import { defineTool, z, type AnyToolDefinition } from '@friday/llm';
import { nanoid } from 'nanoid';
import type { CanvasStore } from './canvas.js';

/** Pictures from OpenAI's image service. Offered only when its key is set, because each one costs money. */
export function buildPictureTools(canvas: CanvasStore, apiKey: string, model: string, url = 'https://api.openai.com/v1/images/generations'): AnyToolDefinition[] {
  if (!apiKey) return [];
  return [
    defineTool({
      name: 'picture_create',
      description: 'Create a realistic or painted picture. It costs the user a little money, so use it only when they ask for a picture, photo or painting. For logos, diagrams, icons and simple posters use a canvas drawing, which is free.',
      tags: ['ui', 'canvas'],
      effect: 'friday',
      input: z.object({
        title: z.string().max(100),
        description: z.string().min(5).max(3000),
        shape: z.enum(['square', 'wide', 'tall']).optional(),
      }),
      outbound: ({ description }) => ({ kind: 'query', text: description }),
      run: async ({ title, description, shape }, ctx) => {
        const size = shape === 'wide' ? '1536x1024' : shape === 'tall' ? '1024x1536' : '1024x1024';
        const res = await fetch(url, {
          method: 'POST',
          headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify({ model, prompt: description, size, n: 1 }),
          signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(150_000)]),
        });
        const data = (await res.json().catch(() => ({}))) as { data?: Array<{ b64_json?: string }>; error?: { message?: string } };
        const image = data.data?.[0]?.b64_json;
        if (!res.ok || !image) throw new Error(`The picture service said no: ${data.error?.message ?? res.status}`);
        canvas.put({ id: nanoid(8), title, blocks: [{ id: 'picture', type: 'picture', dataUrl: `data:image/png;base64,${image}`, caption: title }] }, ctx.turnId);
        return { shown: true };
      },
    }),
  ];
}
