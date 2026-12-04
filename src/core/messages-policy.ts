/**
 * Messages rules for Excel Tutors Academy. Pure helpers (no database), unit-tested.
 *
 * The academy's students are individual subscribers from many schools and its parents are strangers to
 * one another, so Messages never opens private chat between students, between parents, or between a parent
 * and someone else's child. Students and parents talk with the administration; administrators coordinate
 * in their own group; every parent and every member of staff belongs to the PTA automatically; each class
 * has an announcement group that administrators post in (the Developer may open it to students).
 */
import { checkForumMessage, parseBlockedWords, BLOCK_MESSAGES } from "./forum-filter";
import { findLink, moderate } from "./moderation";

export type UserType = "STUDENT" | "ADMIN" | "TEACHER" | "SUPER_ADMIN" | "PARENT";
export const isStaff = (t: string) => t === "ADMIN" || t === "TEACHER" || t === "SUPER_ADMIN";

export type AutoRule = { kind: "manual" } | { kind: "staff" } | { kind: "staff_parents" } | { kind: "class"; classId: string };
export type DefaultGroup = { key: string; name: string; description: string; rule: AutoRule; adminsOnlyPost: boolean };

export const DEFAULT_GROUPS: DefaultGroup[] = [
  { key: "admins", name: "Administrators", description: "Internal coordination for the academy's administrators.", rule: { kind: "staff" }, adminsOnlyPost: false },
  { key: "pta", name: "PTA", description: "Parent-Teacher Association: every parent and every administrator belongs automatically.", rule: { kind: "staff_parents" }, adminsOnlyPost: false },
];

export const classGroupKey = (classId: string) => `class:${classId}`;

export type Person = { id: string; userType: string; classId: string | null };

/** Does this person belong to a group with this automatic rule? */
export function qualifies(p: Person, rule: AutoRule): boolean {
  switch (rule.kind) {
    case "manual": return false;
    case "staff": return isStaff(p.userType);
    case "staff_parents": return isStaff(p.userType) || p.userType === "PARENT";
    // Class groups: the class's students, with the administrators who post the announcements.
    case "class": return isStaff(p.userType) || (p.userType === "STUDENT" && p.classId === rule.classId);
  }
}

export type DmPolicy = { staffStaff: boolean; parentStaff: boolean; studentStaff: "OFF" | "ALL_STAFF" };

/**
 * May `a` start (or keep using) a private chat with `b`? Only conversations that involve the administration
 * are ever possible; the Developer (Super Admin) and moderators can always be reached.
 */
export function canDirect(a: { id: string; userType: string }, b: { id: string; userType: string }, p: DmPolicy, mods: { a?: boolean; b?: boolean } = {}): boolean {
  if (a.id === b.id) return false;
  const sa = isStaff(a.userType), sb = isStaff(b.userType);
  if (!sa && !sb) return false; // student↔student, parent↔parent, parent↔student: never
  if (sa && sb) return p.staffStaff || a.userType === "SUPER_ADMIN" || b.userType === "SUPER_ADMIN" || !!mods.a || !!mods.b;
  const other = sa ? a : b, member = sa ? b : a;
  const otherIsBoss = other.userType === "SUPER_ADMIN" || (sa ? !!mods.a : !!mods.b);
  if (member.userType === "PARENT") return p.parentStaff || otherIsBoss;
  if (member.userType === "STUDENT") return p.studentStaff === "ALL_STAFF" || otherIsBoss;
  return false;
}

export const MAX_ATTACHMENT = 2 * 1024 * 1024;
export const MAX_TEXT = 2000;
export const REACTIONS = ["👍", "❤️", "😂", "😮", "🙏", "👏", "✅"];

/** Mentions are written as @[Display Name](uuid) by the composer; only real members are kept. */
export function parseMentions(text: string, memberIds: Set<string>): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/@\[[^\]]{1,80}\]\(([0-9a-f-]{36})\)/gi)) if (memberIds.has(m[1].toLowerCase())) out.add(m[1].toLowerCase());
  return [...out];
}
export const plainText = (text: string) => text.replace(/@\[([^\]]{1,80})\]\([0-9a-f-]{36}\)/gi, "@$1");
/** For the content check, mentions become plain names so "@Ade" is not mistaken for a social-media handle. */
const forCheck = (text: string) => text.replace(/@\[([^\]]{1,80})\]\([0-9a-f-]{36}\)/gi, "$1");

export function withinWindow(createdAt: Date | string, minutes: number, now = Date.now()): boolean {
  return now - new Date(createdAt).getTime() <= minutes * 60_000;
}

export const listOf = (s: string) => s.split(/[\n,]/).map((x) => x.trim().toLowerCase()).filter(Boolean);

export type CheckResult = { ok: true; text: string } | { ok: false; category: string; reason: string; match: string };

/**
 * One check for every message: the academy's forum filter (contacts, addresses, social handles and the
 * Developer's blocked words) plus the Messages rules (foul language, insults, flirting, links outside the
 * approved websites).
 */
export function checkMessage(raw: string, o: { blockedWords: string; allowedWords: string; allowedDomains: string[]; maxLength?: number }): CheckResult {
  const text = raw.replace(/\r\n/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim();
  if (!text) return { ok: false, category: "empty", reason: "Type a message first.", match: "" };
  if (text.length > (o.maxLength ?? MAX_TEXT)) return { ok: false, category: "length", reason: `Messages are limited to ${o.maxLength ?? MAX_TEXT} characters.`, match: "" };
  const plain = forCheck(text);
  const allowed = listOf(o.allowedWords);
  const link = findLink(plain, o.allowedDomains);
  if (link) return { ok: false, category: "link", match: link, reason: "Links to outside websites are not allowed here. Ask an administrator if a website should be approved." };
  // Approved links are taken out before the forum filter, which refuses every link.
  // Dates, times and money are set aside too: the forum filter would read "2026-12-12 10:00" as a phone number.
  const withoutApproved = plain
    .replace(/\b(?:https?:\/\/)?(?:www\.)?[a-z0-9.-]+\.[a-z]{2,}(?:\/\S*)?/gi, " ")
    .replace(/\b\d{4}[-/.]\d{1,2}[-/.]\d{1,2}\b/g, " ")
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, " ")
    .replace(/(?:₦|ngn\s?|\$|£)\s?\d[\d,]*(?:\.\d+)?/gi, " ")
    .replace(/\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b/g, " ");
  const blocked = parseBlockedWords(o.blockedWords).filter((w) => !allowed.includes(w));
  const f = checkForumMessage(withoutApproved || " .", { maxLength: 100_000, blockLinks: true, blockedWords: blocked });
  if (!f.ok && f.reason !== "EMPTY") return { ok: false, category: f.reason.toLowerCase(), match: f.reason, reason: BLOCK_MESSAGES[f.reason].replace("in the forum", "here") };
  const m = moderate(plain, { allowed, allowedDomains: o.allowedDomains });
  if (!m.ok) return { ok: false, category: m.category, match: m.match, reason: m.reason };
  return { ok: true, text };
}
