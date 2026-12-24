import { defineTool, z, type AnyToolDefinition } from '@friday/llm';
import type { Canvas, EventBus, MapCommand } from '@friday/shared';
import { assertPublicHost } from './safe-get.js';

export interface UIEventMap {
  'ui.show_card': { id: string; title: string; body: string; tone: 'info' | 'warn' | 'success' | 'error' };
  'ui.show_list': { id: string; title: string; items: string[] };
  'ui.show_image': { id: string; url: string; caption?: string };
  'ui.show_draft': { id: string; title: string; to?: string; subject?: string; body: string };
  'ui.show_report': { id: string; title: string; body: string; sources: Array<{ title: string; url: string }> };
  'ui.canvas': { canvas: Canvas | null };
  'ui.map': MapCommand;
  'ui.show_file': { id: string; name: string; mime: string; base64: string; bytes: number };
  'ui.sound': { sound: 'off' | 'rain' | 'ocean' | 'wind' | 'brown_noise' | 'white_noise'; minutes?: number };
  'ui.clear': { id?: string };
  'ui.scene_preset': { preset: 'calm' | 'alert' | 'focused' | 'celebrate' };
}

/**
 * Bridge between Claude tool_use and the renderer's holographic UI.
 * Each tool emits a UI event on the provided bus; the WS server forwards
 * matching events to the connected renderer for display.
 */
export function buildUITools(bus: EventBus<UIEventMap>): AnyToolDefinition[] {
  return [
    defineTool({
      name: 'ui_show_card',
      description: 'Display a small information card on the holographic dashboard.',
      tags: ['ui'],
      effect: 'friday',
      input: z.object({
        title: z.string().max(80),
        body: z.string().max(800),
        tone: z.enum(['info', 'warn', 'success', 'error']).optional(),
      }),
      run: async ({ title, body, tone }, ctx) => {
        const id = `${ctx.turnId}:card:${Date.now()}`;
        await bus.emit('ui.show_card', { id, title, body, tone: tone ?? 'info' });
        return { displayed: true, id };
      },
    }),

    defineTool({
      name: 'ui_show_list',
      description: 'Display a bulleted list of short items on the dashboard.',
      tags: ['ui'],
      effect: 'friday',
      input: z.object({
        title: z.string().max(80),
        items: z.array(z.string().max(200)).min(1).max(20),
      }),
      run: async ({ title, items }, ctx) => {
        const id = `${ctx.turnId}:list:${Date.now()}`;
        await bus.emit('ui.show_list', { id, title, items });
        return { displayed: true, id, count: items.length };
      },
    }),

    defineTool({
      name: 'ui_show_image',
      description: 'Display an image (https URL) on the dashboard.',
      tags: ['ui'],
      effect: 'friday',
      input: z.object({
        url: z.string().url(),
        caption: z.string().max(200).optional(),
      }),
      outbound: ({ url }) => ({ kind: 'url', text: url }),
      run: async ({ url, caption }, ctx) => {
        await assertPublicHost(url);
        const id = `${ctx.turnId}:img:${Date.now()}`;
        await bus.emit('ui.show_image', { id, url, caption });
        return { displayed: true, id };
      },
    }),

    defineTool({
      name: 'draft_show',
      description: 'Show a finished draft (email, message, post, letter) that the user can copy and send themselves. You cannot send anything.',
      tags: ['ui'],
      effect: 'friday',
      input: z.object({
        title: z.string().max(80).describe('e.g. "Email to the landlord"'),
        to: z.string().max(200).optional(),
        subject: z.string().max(200).optional(),
        body: z.string().min(1).max(8000),
      }),
      run: async (draft, ctx) => {
        const id = `${ctx.turnId}:draft:${Date.now()}`;
        await bus.emit('ui.show_draft', { id, ...draft });
        return { displayed: true, note: 'The user can copy it. Nothing was sent.' };
      },
    }),

    defineTool({
      name: 'ui_set_scene',
      description: 'Switch the holographic scene mood. Use when the conversation tone shifts.',
      tags: ['ui'],
      effect: 'friday',
      input: z.object({ preset: z.enum(['calm', 'alert', 'focused', 'celebrate']) }),
      run: async ({ preset }) => {
        await bus.emit('ui.scene_preset', { preset });
        return { set: preset };
      },
    }),

    defineTool({
      name: 'background_sound',
      description: 'Play a calm background sound for focus, sleep or relaxing, or turn it off.',
      tags: ['ui'],
      effect: 'friday',
      input: z.object({
        sound: z.enum(['off', 'rain', 'ocean', 'wind', 'brown_noise', 'white_noise']),
        minutes: z.number().positive().max(600).optional().describe('Fades out after this long'),
      }),
      run: async (input) => {
        await bus.emit('ui.sound', input);
        return { playing: input.sound };
      },
    }),

    defineTool({
      name: 'ui_clear',
      description: 'Dismiss dashboard cards. Omit id to clear all.',
      tags: ['ui'],
      effect: 'friday',
      input: z.object({ id: z.string().optional() }),
      run: async ({ id }) => {
        await bus.emit('ui.clear', id ? { id } : {});
        return { cleared: true };
      },
    }),
  ];
}
