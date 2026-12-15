import { Mention, PendingMessage, SendMessage } from './Models';

// This module has no device APIs and is exercised by Node code tests via the TypeScript compiler.
export function normalizeOrigin(input: string, allowLan: boolean): string {
  const value = input.trim().replace(/\/$/, '');
  const match = /^(https?):\/\/([a-zA-Z0-9.-]+)(?::([0-9]{1,5}))?$/.exec(value);
  if (!match) throw new Error('Use a server origin, for example https://qianji.example.com');
  const host = match[2].toLowerCase();
  if (host.length > 253 || host.split('.').some((part: string) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) {
    throw new Error('Invalid server hostname');
  }
  const port = match[3] ? Number(match[3]) : 0;
  if (match[3] && (port < 1 || port > 65535)) throw new Error('Invalid port');
  const parts = host.split('.').map((part: string) => Number(part));
  const ipv4 = parts.length === 4 && host.split('.').every((part: string) => /^(0|[1-9][0-9]{0,2})$/.test(part)) && parts.every((n: number) => n <= 255);
  if (/^[0-9.]+$/.test(host) && !ipv4) throw new Error('Invalid IP address');
  const local = host === 'localhost' || (ipv4 && (parts[0] === 127 || parts[0] === 10 || (parts[0] === 192 && parts[1] === 168) || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)));
  if (match[1] === 'http' && (!allowLan || !local)) throw new Error('HTTPS is required. Local HTTP requires explicit LAN consent.');
  const defaultPort = (match[1] === 'https' && port === 443) || (match[1] === 'http' && port === 80);
  return match[1] + '://' + host + (port && !defaultPort ? ':' + port.toString() : '');
}

export function sessionCookie(values: string[]): string | undefined {
  for (const value of values) {
    const match = /^tb_session=([^;]*)(?:;|$)/.exec(value.trim());
    if (!match) continue;
    if (!match[1] || /(?:^|;)\s*Max-Age=0(?:;|$)/i.test(value)) return '';
    if (!/^[a-f0-9]{64}$/.test(match[1])) throw new Error('Invalid session cookie');
    return 'tb_session=' + match[1];
  }
  return undefined;
}

export function rebaseMentions(prior: string, next: string, mentions: Mention[]): Mention[] {
  let prefix = 0;
  while (prefix < prior.length && prefix < next.length && prior[prefix] === next[prefix]) prefix++;
  let suffix = 0;
  while (suffix < prior.length - prefix && suffix < next.length - prefix && prior[prior.length - suffix - 1] === next[next.length - suffix - 1]) suffix++;
  const end = prior.length - suffix;
  const delta = next.length - prior.length;
  const out: Mention[] = [];
  for (const mention of mentions) {
    if (mention.end <= prefix) out.push(mention);
    else if (mention.start >= end) out.push({ kind: mention.kind, memberId: mention.memberId, start: mention.start + delta, end: mention.end + delta });
  }
  return out;
}

export function safeApiPath(path: string): string {
  if (!/^\/[a-zA-Z0-9/?=&%_.-]+$/.test(path) || path.startsWith('//') || path.includes('..') || /%2f|%5c|%2e/i.test(path)) {
    throw new Error('Invalid API path');
  }
  return '/api' + path;
}

export function sendPayload(pending: PendingMessage): SendMessage {
  const result:SendMessage = { body: pending.draft.body, mentions: pending.draft.mentions,
    attachments: pending.draft.attachments.map((file) => file.id), requestId: pending.requestId };
  if(pending.computerTarget) result.computerTarget=pending.computerTarget;
  if(pending.discussionOnly) result.discussionOnly=true;
  return result;
}
