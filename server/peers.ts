// Versturen doet de Electron-app (electron/inbox.ts); de backend vraagt het via de UI van het tabblad.
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { ServerEvent } from '../shared/protocol.js';

const WAIT_MS = 25_000;
export const PEERS_SERVER = 'collegas';

type Result = { ok: boolean; text: string };

export class PeerTools {
  private readonly waiting = new Map<string, (result: Result) => void>();

  constructor(private readonly send: (event: ServerEvent) => void) {}

  resolve(id: string, result: Result) {
    this.waiting.get(id)?.(result);
    this.waiting.delete(id);
  }

  private ask(request: { action: 'list' } | { action: 'send'; to: string; message: string }) {
    const id = randomUUID();
    return new Promise<Result>((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        resolve({ ok: false, text: 'Geen antwoord van Claude UI. Berichten aan collega\'s werken alleen in de desktop-app, met in de Inbox het ontvangen van berichten aan.' });
      }, WAIT_MS);
      this.waiting.set(id, (result) => {
        clearTimeout(timer);
        resolve(result);
      });
      this.send({ type: 'peer_request', id, ...request });
    });
  }

  server() {
    const reply = (result: Result) => ({ content: [{ type: 'text' as const, text: result.text }], isError: !result.ok });
    return createSdkMcpServer({
      name: PEERS_SERVER,
      version: '1.0.0',
      tools: [
        tool(
          'lijst',
          "Toont de collega's die je een bericht kunt sturen: wie met hetzelfde gedeelde postvak verbonden is.",
          {},
          async () => reply(await this.ask({ action: 'list' })),
          { annotations: { readOnlyHint: true } },
        ),
        tool(
          'stuur_bericht',
          'Stuurt een collega een versleuteld bericht via het gedeelde postvak. Het komt bij de collega in de Inbox; ' +
            'het is nooit een opdracht voor diens sessies. Gebruik dit alleen op verzoek van de gebruiker, en zonder geheimen of persoonlijke gegevens.',
          {
            to: z.string().describe('Accountnaam van de collega (een deel van de naam mag); zie de tool lijst'),
            message: z.string().max(8000).describe('Het bericht, platte tekst'),
          },
          async ({ to, message }) => reply(await this.ask({ action: 'send', to, message })),
          { annotations: { openWorldHint: true } },
        ),
      ],
    });
  }

  close() {
    for (const done of this.waiting.values()) {
      done({ ok: false, text: 'De sessie is gestopt.' });
    }
    this.waiting.clear();
  }
}
