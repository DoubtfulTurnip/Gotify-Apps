import {Message} from "../models/message.model";

export type DeliveryMode = "live" | "poll";
export type DeliveryState = "connecting" | "live" | "polling" | "offline" | "auth" | "backlog" | "permission";
export interface ConnectionConfig { url: string; token: string; deliveryMode?: DeliveryMode; }
export interface DeliveryStatus { state: DeliveryState; unread: number[]; lastSync?: number; }
export interface DeliveryRecord extends DeliveryStatus {
  cursor: number | null;
  seen: number[];
  scanBefore?: number;
  scanHigh?: number;
}
export type DeliveryStatusMap = Record<string, DeliveryStatus>;
export type DeliveryRecordMap = Record<string, DeliveryRecord>;

export function freshRecord(): DeliveryRecord {
  return {state: "connecting", unread: [], cursor: null, seen: []};
}

function validId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** Only the server's monotonically increasing message ID is persisted. */
export function restoreRecord(value: unknown): DeliveryRecord {
  if (!value || typeof value !== "object") { return freshRecord(); }
  const r = value as DeliveryRecord;
  const ids = (x: unknown) => Array.isArray(x) ? [...new Set(x.filter(validId))] : [];
  const out = freshRecord();
  out.cursor = validId(r.cursor) || r.cursor === 0 ? r.cursor : null;
  out.unread = ids(r.unread);
  out.seen = ids(r.seen);
  if (validId(r.scanBefore) && validId(r.scanHigh)) {
    out.scanBefore = r.scanBefore; out.scanHigh = r.scanHigh;
  }
  if (typeof r.lastSync === "number" && Number.isFinite(r.lastSync)) { out.lastSync = r.lastSync; }
  return out;
}

export function observeId(record: DeliveryRecord, id: number): boolean {
  if (!validId(id) || (record.cursor !== null && id <= record.cursor) || record.seen.includes(id)) {
    return false;
  }
  record.seen.push(id);
  if (!record.unread.includes(id)) { record.unread.push(id); }
  return true;
}

export function markRecordRead(record: DeliveryRecord, id?: number): void {
  record.unread = id === undefined ? [] : record.unread.filter(candidate => candidate !== id);
  if (validId(id) && (record.cursor === null || id > record.cursor) && !record.seen.includes(id)) {
    record.seen.push(id);
  }
}

export interface Page { messages: unknown[]; paging: { since: number }; }
export interface ReconcileResult { complete: boolean; newMessages: Message[]; }

/** Read up to a fixed number of server pages per pass. Never advance the
 * committed high-water mark until the older boundary has been reached.
 * A partial pass persists the pagination cursor and resumes on the next
 * alarm, so arbitrary gaps are not dropped. */
export async function reconcileRecord(
  record: DeliveryRecord, url: string, getPage: (before: number) => Promise<Page>,
  maxPages = 5, active: () => boolean = () => true, discovered: (message: Message) => void = () => {},
): Promise<ReconcileResult> {
  const newMessages: Message[] = [];
  let before = record.scanBefore || 0;
  let high = record.scanHigh || 0;
  // Keep the newest notifications timely even during lengthy older backfill.
  // Do not move scanHigh or the old checkpoint: that would lose the gap
  // between the original snapshot and the newest page.
  if (before) {
    const latest = await getPage(0);
    if (!active()) { return {complete: false, newMessages: []}; }
    if (!Array.isArray(latest.messages)) { throw new Error("Invalid message response"); }
    for (const raw of latest.messages) {
      if (!raw || typeof raw !== "object" || !validId((raw as Message).id)) {
        throw new Error("Invalid message identifier");
      }
      const msg = new Message().deserialize(raw).setURL(url);
      if (observeId(record,msg.id)) { newMessages.push(msg); discovered(msg); }
    }
  }
  for (let i = 0; i < maxPages; i++) {
    const page = await getPage(before);
    if (!active()) { return {complete: false, newMessages: []}; }
    if (!Array.isArray(page.messages) || !page.paging || typeof page.paging.since !== "number") {
      throw new Error("Invalid message response");
    }
    const msgs = page.messages.map(raw => {
      if (!raw || typeof raw !== "object" || !validId((raw as Message).id)) {
        throw new Error("Invalid message identifier");
      }
      return new Message().deserialize(raw).setURL(url);
    }).sort((a, b) => b.id - a.id);
    if (before && msgs.some(msg => msg.id >= before)) { throw new Error("Invalid pagination boundary"); }
    if (record.cursor === null) {
      // First use/upgrade: do not count all historic server messages as newly
      // unread. Live messages seen during initialisation remain unread.
      record.cursor = msgs[0]?.id || 0;
      record.seen = record.seen.filter(id => id > record.cursor);
      record.lastSync = Date.now();
      return {complete: true, newMessages};
    }
    if (!before) { high = msgs[0]?.id || record.cursor; }
    const reached = msgs.some(m => m.id <= record.cursor);
    for (const msg of msgs) {
      if (observeId(record, msg.id)) { newMessages.push(msg); discovered(msg); }
    }
    const next = page.paging.since;
    if (reached || next === 0 || msgs.length === 0) {
      record.cursor = Math.max(record.cursor, high);
      record.seen = record.seen.filter(id => id > record.cursor);
      delete record.scanBefore; delete record.scanHigh;
      record.lastSync = Date.now();
      return {complete: true, newMessages};
    }
    if (!validId(next) || next !== msgs[msgs.length - 1].id || (before && next >= before)) {
      throw new Error("Invalid pagination cursor");
    }
    record.scanBefore = before = next;
    record.scanHigh = high;
  }
  return {complete: false, newMessages};
}

export function permissionPattern(url: string): string | null {
  try {
    const p = new URL(url);
    if (!(p.protocol === "https:" || p.protocol === "http:") || p.username || p.password || p.search || p.hash) { return null; }
    return p.protocol + "//" + p.hostname + "/*";
  } catch { return null; }
}

export function publicStatus(records: Map<string, DeliveryRecord>): DeliveryStatusMap {
  return Object.fromEntries([...records].map(([url, r]) => [url, {
    state: r.state, unread: [...r.unread], ...(r.lastSync !== undefined ? {lastSync: r.lastSync} : {}),
  }]));
}
