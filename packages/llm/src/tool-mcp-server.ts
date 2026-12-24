import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AnthropicToolDescriptor, ToolContext, ToolRegistry } from './tool-registry.js';
import { ImageOutput, stringifyToolOutput } from './provider.js';

export interface ToolSession {
  readonly key: string;
  readonly tools: AnthropicToolDescriptor[];
  /** Set for the duration of a turn; tool calls outside a turn are refused. */
  active: { registry: ToolRegistry; ctx: ToolContext } | null;
}

/**
 * Loopback-only MCP endpoint that exposes Friday's tools to the Claude CLI.
 * Each CLI process gets its own bearer key, limited to that process's tools.
 */
export class ToolMcpServer {
  private server: Server | null = null;
  private starting: Promise<string> | null = null;
  private sessions = new Map<string, ToolSession>();

  /** Start on first use; resolves to the endpoint URL. */
  url(): Promise<string> {
    this.starting ??= new Promise((resolve, reject) => {
      const server = createServer((req, res) => {
        this.handle(req, res).catch(() => {
          if (!res.headersSent) res.writeHead(500);
          res.end();
        });
      });
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
      });
      this.server = server;
    });
    return this.starting;
  }

  open(tools: AnthropicToolDescriptor[]): ToolSession {
    const session: ToolSession = { key: randomUUID(), tools, active: null };
    this.sessions.set(session.key, session);
    return session;
  }

  release(session: ToolSession): void {
    session.active = null;
    this.sessions.delete(session.key);
  }

  async close(): Promise<void> {
    this.sessions.clear();
    this.server?.closeAllConnections();
    this.server?.close();
    this.server = null;
    this.starting = null;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const key = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    const session = key ? this.sessions.get(key) : undefined;
    if (!session) {
      res.writeHead(401).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' }).end();
      return;
    }

    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const msg = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (msg.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    const reply = await this.dispatch(session, msg);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, ...reply }));
  }

  private async dispatch(
    session: ToolSession,
    msg: { method: string; params?: any },
  ): Promise<{ result: unknown } | { error: { code: number; message: string } }> {
    switch (msg.method) {
      case 'initialize':
        return {
          result: {
            protocolVersion: msg.params?.protocolVersion ?? '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'friday', version: '0.1.0' },
          },
        };
      case 'ping':
        return { result: {} };
      case 'tools/list':
        return {
          result: {
            tools: session.tools.map((t) => ({
              name: t.name,
              description: t.description,
              inputSchema: t.input_schema,
            })),
          },
        };
      case 'tools/call': {
        const name = msg.params?.name;
        const active = session.active;
        if (!active || active.ctx.token.isCancelled || !session.tools.some((t) => t.name === name)) {
          return { result: toolResult(`Tool not available: ${name}`, true) };
        }
        const out = await active.registry.invoke(name, msg.params?.arguments ?? {}, active.ctx);
        return { result: toolResult(out.ok ? out.output : out.error, !out.ok) };
      }
      default:
        return { error: { code: -32601, message: `Method not found: ${msg.method}` } };
    }
  }
}

function toolResult(output: unknown, isError: boolean) {
  if (output instanceof ImageOutput) {
    return {
      content: [
        { type: 'text', text: output.note },
        { type: 'image', data: output.data, mimeType: output.mediaType },
      ],
      isError,
    };
  }
  return { content: [{ type: 'text', text: stringifyToolOutput(output) }], isError };
}
