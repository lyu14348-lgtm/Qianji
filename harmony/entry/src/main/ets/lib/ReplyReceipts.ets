import { Delivery } from './Models';

// Actionable requests and uncertain outcomes must stay beside the message.
export function inlineReceipt(status: string): boolean {
  return status === 'awaiting_approval' || status === 'operation_uncertain' ||
    status === 'launch_unverified' || status === 'outcome_unknown' ||
    status === 'sensitive_input_blocked';
}

export function replyRows(deliveries: Delivery[]): Delivery[] {
  return deliveries.filter((row: Delivery) => row.status !== 'platform_received' && !inlineReceipt(row.status));
}

export function replySummary(rows: Delivery[], english: boolean): string {
  const parts: string[] = [];
  let replied = 0;
  let working = 0;
  let queued = 0;
  rows.forEach((row: Delivery) => {
    if (row.status === 'replied') replied++;
    if (row.status === 'running') working++;
    if (row.status === 'queued') queued++;
  });
  const attention = rows.length - replied - working - queued;
  if (replied) parts.push(english ? replied.toString() + ' replied' : '已回复 ' + replied.toString());
  if (working) parts.push(english ? working.toString() + ' in progress' : '处理中 ' + working.toString());
  if (queued) parts.push(english ? queued.toString() + ' queued' : '排队中 ' + queued.toString());
  if (attention > 1 && attention === rows.length) {
    return english ? attention.toString() + ' agents need attention' : attention.toString() + ' 个智能体需关注';
  }
  if (attention) parts.push(english ? 'Needs attention (' + attention.toString() + ')' : '需关注 ' + attention.toString());
  return parts.join(' · ');
}
