import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { readable } from '../safe-get.js';

export interface EmailAccount {
  host: string;
  port: number;
  user: string;
  password: string;
}

export interface EmailSummary {
  id: number;
  from: string;
  subject: string;
  date: string;
  unread: boolean;
}

/**
 * Reads the inbox over IMAP. The mailbox is opened read-only (EXAMINE), so the
 * mail server itself refuses to delete, move or even mark a message as read.
 */
export class EmailReader {
  constructor(
    private readonly account: EmailAccount,
    private readonly check: () => void,
  ) {}

  list(opts: { days: number; unreadOnly?: boolean; from?: string; text?: string; limit: number }) {
    return this.open(async (client): Promise<EmailSummary[]> => {
      const since = new Date(Date.now() - opts.days * 86_400_000);
      const found = await client.search(
        {
          since,
          ...(opts.unreadOnly && { seen: false }),
          ...(opts.from && { from: opts.from }),
          ...(opts.text && { text: opts.text }),
        },
        { uid: true },
      );
      const newest = (found || []).slice(-opts.limit);
      if (newest.length === 0) return [];
      const out: EmailSummary[] = [];
      this.check();
      for await (const m of client.fetch(newest, { envelope: true, flags: true }, { uid: true })) {
        const from = m.envelope?.from?.[0];
        out.push({
          id: m.uid,
          from: from?.name || from?.address || 'Unknown sender',
          subject: m.envelope?.subject ?? '(no subject)',
          date: (m.envelope?.date ? new Date(m.envelope.date) : new Date(0)).toISOString(),
          unread: !m.flags?.has('\\Seen'),
        });
      }
      return out.reverse();
    });
  }

  read(id: number) {
    return this.open(async (client) => {
      this.check();
      const m = await client.fetchOne(
        String(id),
        { source: { maxLength: 2_000_000 } },
        { uid: true },
      );
      if (!m || !m.source) throw new Error('That email was not found.');
      const mail = await simpleParser(m.source);
      const text = mail.text?.trim() || (mail.html ? readable(mail.html).text : '');
      return {
        from: mail.from?.text ?? '',
        to: [mail.to].flat().map((t) => t?.text ?? '').join(', '),
        subject: mail.subject ?? '',
        date: mail.date?.toISOString() ?? '',
        attachments: mail.attachments.map((a) => a.filename ?? a.contentType),
        text: text.slice(0, 12_000),
      };
    });
  }

  private async open<T>(work: (client: ImapFlow) => Promise<T>): Promise<T> {
    this.check();
    const { host, port, user, password } = this.account;
    const client = new ImapFlow({
      host,
      port,
      secure: port === 993,
      // Without this a server that offers no encryption would get the password in clear.
      ...(port !== 993 && { doSTARTTLS: true }),
      auth: { user, pass: password },
      logger: false,
      connectionTimeout: 10_000,
    });
    client.on('error', () => {});
    try {
      await client.connect();
      await client.mailboxOpen('INBOX', { readOnly: true });
      return await work(client);
    } catch (err) {
      const e = err as Error & { authenticationFailed?: boolean; responseText?: string };
      if (e.authenticationFailed) {
        throw new Error('The mail server refused the sign-in. Check EMAIL_USER and EMAIL_PASSWORD in .env; most providers need an app password.');
      }
      throw new Error(e.responseText ?? e.message);
    } finally {
      await client.logout().catch(() => client.close());
    }
  }
}
