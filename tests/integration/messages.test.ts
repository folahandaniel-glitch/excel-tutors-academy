/**
 * Messages, end-to-end through the service layer on a real, migrated PostgreSQL engine:
 * group isolation, automatic PTA and class groups, private-chat policy, content rules, pauses shared
 * with the forum, receipts, editing and deleting, Developer oversight and attachments.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { zipSync, strToU8 } from "fflate";
import sharp from "sharp";
import { freshDb } from "../support/db";
import type { DB } from "@/server/db";
import * as S from "@/server/db/schema";
import type { Actor } from "@/server/audit";
import { AppError } from "@/server/errors";
import { seedPlatform } from "@/server/seed";
import { activateCode, generateCodes } from "@/server/services/access";
import { getDefaultSchoolId, putSetting, SETTING_DEFAULTS } from "@/server/settings";
import { prepareAttachment } from "@/server/attachments";
import { q } from "@/server/raw-sql";
import * as M from "@/server/services/messages";

const ctx = { ip: "127.0.0.1", userAgent: "vitest" };
let db: DB;
let close: () => Promise<void>;
let schoolId: string;
const A: Record<string, Actor> = {};

async function user(tag: string, userType: Actor["userType"], classCode?: string, perms: string[] = []): Promise<Actor> {
  const [u] = await db.insert(S.users).values({ schoolId, email: `${tag}@msg.test`, passwordHash: "x", userType, firstName: tag[0].toUpperCase() + tag.slice(1), lastName: "Test" }).returning();
  if (userType === "STUDENT") {
    const [cls] = await db.select().from(S.classes).where(eq(S.classes.code, classCode ?? "SS2"));
    await db.insert(S.students).values({ userId: u.id, schoolId, studentNumber: `MSG/${tag}`, classId: cls.id });
  }
  return { id: u.id, schoolId, userType, permissions: new Set(perms), name: `${u.firstName} Test`, email: u.email } as Actor;
}

async function code(p: Promise<unknown>, c: string) {
  await expect(p).rejects.toSatisfy((e: unknown) => e instanceof AppError && e.code === c);
}

const groupId = async (key: string) => (await q`SELECT id FROM msg_conversations WHERE key = ${key}`)[0]?.id as string;
const names = async (a: Actor) => { await M.prepareFor(a); return (await M.inbox(a)).conversations.map((c) => c.name); };

beforeAll(async () => {
  ({ db, close } = await freshDb());
  await seedPlatform({ sampleContent: false });
  schoolId = await getDefaultSchoolId();
  // Students follow the forum's opening hours; keep them open all day for the test.
  await putSetting(schoolId, "forum", { ...SETTING_DEFAULTS.forum, openHour: 0, closeHour: 24 }, crypto.randomUUID());
  A.dev = await user("developer", "SUPER_ADMIN");
  A.admin = await user("admin", "ADMIN");
  A.admin2 = await user("registrar", "ADMIN");
  A.mod = await user("moderator", "ADMIN", undefined, ["messages.moderate"]);
  // The moderator's permission comes from a role, as the Developer would set it in Roles & Permissions.
  const [role] = await db.insert(S.roles).values({ schoolId, key: "msg-mod", name: "Messages moderator" }).returning();
  await db.insert(S.rolePermissions).values({ roleId: role.id, permissionKey: "messages.moderate" });
  await db.insert(S.userRoles).values({ userId: A.mod.id, roleId: role.id });
  A.ada = await user("ada", "STUDENT", "SS2");
  A.bayo = await user("bayo", "STUDENT", "SS2");
  A.chi = await user("chi", "STUDENT", "SS1");
  A.mum = await user("mum", "PARENT");
  A.dad = await user("dad", "PARENT");
  A.noaccess = await user("noaccess", "PARENT");
  // Students and parents need running access codes, exactly as in production.
  for (const s of [A.ada, A.bayo, A.chi]) await activateCode(s, (await generateCodes(A.dev, { count: 1 }, ctx)).codes[0], ctx);
  for (const p of [A.mum, A.dad]) await activateCode(p, (await generateCodes(A.dev, { count: 1, audience: "PARENT" }, ctx)).codes[0], ctx);
  // Everyone opens Messages once, which is when automatic membership is applied.
  for (const a of Object.values(A)) await M.prepareFor(a);
}, 180_000);

afterAll(async () => close());

describe("groups and isolation", () => {
  it("creates Administrators, PTA and one group per class, with automatic membership", async () => {
    const admin = await names(A.admin);
    expect(admin).toEqual(expect.arrayContaining(["Administrators", "PTA", "Class: SS2", "Class: SS1"]));
    const mum = await names(A.mum);
    expect(mum).toEqual(["PTA"]);
    const ada = await names(A.ada);
    expect(ada).toHaveLength(1);
    expect(ada[0]).toMatch(/^Class: SS\s?2/);
    expect(await names(A.chi)).toEqual([expect.stringMatching(/^Class: SS\s?1/)]);
  });

  it("refuses anyone outside a conversation", async () => {
    const admins = await groupId("admins"), pta = await groupId("pta");
    const [ss1] = await q`SELECT id FROM msg_conversations WHERE name ~ '^Class: SS ?1'`;
    await code(M.access(A.mum, admins, ctx), "NOT_FOUND");
    await code(M.access(A.ada, pta, ctx), "NOT_FOUND");
    await code(M.access(A.ada, ss1.id, ctx), "NOT_FOUND");
    await code(M.access(A.ada, "not-a-uuid", ctx), "NOT_FOUND");
    const [ev] = await q`SELECT 1 FROM security_events WHERE type = 'IDOR_ATTEMPT' AND user_id = ${A.ada.id}`;
    expect(ev).toBeTruthy();
  });

  it("parents without a running parent code cannot use Messages", async () => {
    await code(M.requireMessagesUser(A.noaccess), "ACCESS_REQUIRED");
  });
});

describe("posting rules", () => {
  it("administrators post in the PTA and parents read, see unread counts and mentions", async () => {
    const pta = await groupId("pta");
    const a = await M.access(A.admin, pta, ctx);
    const r = await M.sendText(A.admin, a, { text: `Welcome @[Mum Test](${A.mum.id}). PTA meeting on 2026-12-12 at 10:00.` }, ctx);
    const inbox = await M.inbox(A.mum);
    const c = inbox.conversations.find((x) => x.id === pta)!;
    expect(c.unread).toBe(1);
    expect(c.mentions).toBe(1);
    const feed = await M.messages(A.mum, await M.access(A.mum, pta, ctx));
    expect(feed.messages.map((m) => m.id)).toContain(r.id);
    const [n] = await q`SELECT title FROM notifications WHERE user_id = ${A.mum.id} AND link LIKE '/parent/messages%'`;
    expect(n.title).toMatch(/mentioned you/);
  });

  it("class groups: students read and react; only administrators post unless the Developer opens it", async () => {
    const [ss2] = await q`SELECT id FROM msg_conversations WHERE name ~ '^Class: SS ?2'`;
    const ann = await M.sendText(A.admin, await M.access(A.admin, ss2.id, ctx), { text: "Mock examination opens on Monday." }, ctx);
    const as = await M.access(A.ada, ss2.id, ctx);
    await code(M.sendText(A.ada, as, { text: "Thank you" }, ctx), "FORBIDDEN");
    await M.react(A.ada, as, ann.id, "🙏");
    await putSetting(schoolId, "messages", { ...SETTING_DEFAULTS.messages, studentsPostInClassGroups: true }, A.dev.id);
    await M.sendText(A.ada, as, { text: "Thank you, sir." }, ctx);
    await putSetting(schoolId, "messages", SETTING_DEFAULTS.messages, A.dev.id);
  });

  it("students and parents see only the administrators in member lists, and other members as 'First L.'", async () => {
    const pta = await groupId("pta");
    await M.sendText(A.dad, await M.access(A.dad, pta, ctx), { text: "Good evening, everyone." }, ctx);
    const info = await M.details(A.mum, await M.access(A.mum, pta, ctx), ctx);
    expect(info.members.every((m) => m.role !== "Parent" || m.id === A.mum.id)).toBe(true);
    expect(info.total).toBeGreaterThan(info.members.length);
    const feed = await M.messages(A.mum, await M.access(A.mum, pta, ctx));
    expect(feed.messages.find((m) => m.sender.startsWith("Dad"))?.sender).toBe("Dad T.");
    const staffView = await M.messages(A.admin, await M.access(A.admin, pta, ctx));
    expect(staffView.messages.find((m) => m.sender.startsWith("Dad"))?.sender).toBe("Dad Test");
  });
});

describe("private chats", () => {
  it("students and parents reach the administration only", async () => {
    expect(await M.openDirect(A.ada, A.admin.id)).toMatch(M.UUID);
    expect(await M.openDirect(A.mum, A.admin.id)).toMatch(M.UUID);
    await code(M.openDirect(A.ada, A.bayo.id), "FORBIDDEN");
    await code(M.openDirect(A.mum, A.dad.id), "FORBIDDEN");
    await code(M.openDirect(A.mum, A.ada.id), "FORBIDDEN");
    const people = await M.directory(A.ada, "");
    expect(people.every((p) => ["Developer", "Administrator", "Teacher"].includes(p.role))).toBe(true);
  });

  it("the Developer's policy applies at once, but the Developer can always be reached", async () => {
    await putSetting(schoolId, "messages", { ...SETTING_DEFAULTS.messages, studentStaff: "OFF" }, A.dev.id);
    await code(M.openDirect(A.bayo, A.admin2.id), "FORBIDDEN");
    expect(await M.openDirect(A.bayo, A.dev.id)).toMatch(M.UUID);
    expect(await M.openDirect(A.bayo, A.mod.id)).toMatch(M.UUID);
    await putSetting(schoolId, "messages", SETTING_DEFAULTS.messages, A.dev.id);
  });

  it("read receipts, reply, edit window, delete for everyone and moderator view", async () => {
    const dm = await M.openDirect(A.mum, A.admin.id);
    const am = await M.access(A.admin, dm, ctx);
    const sent = await M.sendText(A.admin, am, { text: "Your child did well this week." }, ctx);
    let mine = (await M.messages(A.admin, am)).messages.find((m) => m.id === sent.id)!;
    expect(mine.status).not.toBe("read");
    const pm = await M.access(A.mum, dm, ctx);
    await M.messages(A.mum, pm);
    mine = (await M.messages(A.admin, am)).messages.find((m) => m.id === sent.id)!;
    expect(mine.status).toBe("read");
    const reply = await M.sendText(A.mum, pm, { text: "Thank you, ma.", replyTo: sent.id }, ctx);
    await M.editMessage(A.admin, am, sent.id, "Your child did very well this week.", ctx);
    await code(M.editMessage(A.mum, pm, sent.id, "x", ctx), "FORBIDDEN");
    await M.deleteMessage(A.mum, pm, reply.id, ctx);
    const seen = (await M.messages(A.admin, am)).messages.find((m) => m.id === reply.id)!;
    expect(seen.deleted && seen.body === "").toBe(true);
    const dev = await M.access(A.dev, dm, ctx);
    expect(dev.oversight).toBe(true);
    expect((await M.messages(A.dev, dev)).messages.find((m) => m.id === reply.id)!.body).toBe("Thank you, ma.");
    await code(M.sendText(A.dev, dev, { text: "hello" }, ctx), "FORBIDDEN");
    await M.details(A.dev, dev, ctx);
    const [log] = await q`SELECT 1 FROM audit_logs WHERE action = 'messages.oversight_view' AND entity_id = ${dm}`;
    expect(log).toBeTruthy();
    // An administrator who is not part of the chat and not the Developer cannot read it.
    await code(M.access(A.admin2, dm, ctx), "NOT_FOUND");
  });
});

describe("content rules and pauses", () => {
  it("refuses contact details, flirting and foul language, logs them, and pauses after repeated refusals", async () => {
    const pta = await groupId("pta");
    const a = await M.access(A.dad, pta, ctx);
    for (const t of ["call me 0803 123 4567", "my mail is dad@gmail.com", "I love you", "this is shit", "chat me on whatsapp"]) await code(M.sendText(A.dad, a, { text: t }, ctx), "VALIDATION");
    const [{ n }] = await q`SELECT count(*)::int AS n FROM msg_flags WHERE user_id = ${A.dad.id}`;
    expect(n).toBe(5);
    await code(M.sendText(A.dad, a, { text: "Thank you." }, ctx), "FORBIDDEN");
    // The pause is a forum suspension: one record for the whole Community.
    const [s] = await q`SELECT reason FROM forum_suspensions WHERE user_id = ${A.dad.id} AND lifted_at IS NULL`;
    expect(s.reason).toMatch(/Paused automatically/);
    const [alert] = await q`SELECT 1 FROM notifications WHERE user_id = ${A.mod.id} AND title LIKE 'Messaging paused%'`;
    expect(alert).toBeTruthy();
    await q`UPDATE forum_suspensions SET lifted_at = now() WHERE user_id = ${A.dad.id}`;
    await M.sendText(A.dad, a, { text: "Thank you." }, ctx);
  });

  it("reports reach the moderators; ordinary members cannot pin or delete others' messages", async () => {
    const pta = await groupId("pta");
    const [m] = await q`SELECT id FROM msg_messages WHERE conversation_id = ${pta} AND sender_id = ${A.admin.id} LIMIT 1`;
    const a = await M.access(A.mum, pta, ctx);
    await M.report(A.mum, a, m.id, "Testing", ctx);
    const [r] = await q`SELECT status FROM msg_reports WHERE message_id = ${m.id}`;
    expect(r.status).toBe("OPEN");
    await code(M.pin(A.mum, a, m.id, true), "FORBIDDEN");
    await code(M.deleteMessage(A.mum, a, m.id, ctx), "FORBIDDEN");
    expect(M.isModerator(A.mod)).toBe(true);
    expect(M.isModerator(A.admin)).toBe(false);
  });

  it("a removed member is not re-added by the automatic rules", async () => {
    const pta = await groupId("pta");
    await q`UPDATE msg_members SET removed = true WHERE conversation_id = ${pta} AND user_id = ${A.dad.id}`;
    expect(await names(A.dad)).not.toContain("PTA");
    await code(M.access(A.dad, pta, ctx), "NOT_FOUND");
  });
});

describe("attachments", () => {
  it("stores a checked file that only members can read", async () => {
    const dm = await M.openDirect(A.mum, A.admin.id);
    const png = await sharp({ create: { width: 40, height: 40, channels: 3, background: "#1d4ed8" } }).png().toBuffer();
    const p = await prepareAttachment("crest.png", png);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    await M.sendFile(A.admin, await M.access(A.admin, dm, ctx), { data: p.data, name: p.name, mime: p.mime, kind: p.kind, size: p.finalSize, originalSize: p.originalSize, method: p.method, voice: false, duration: null }, "", null, ctx);
    const [f] = await q`SELECT id FROM msg_files ORDER BY created_at DESC LIMIT 1`;
    expect(await M.fileFor(A.mum, f.id)).not.toBeNull();
    expect(await M.fileFor(A.dad, f.id)).toBeNull();
    expect(await M.fileFor(A.admin2, f.id)).toBeNull();
    expect(await M.fileFor(A.dev, f.id)).not.toBeNull();
  });

  it("compresses a large Office file without loss to 2 MB or less", async () => {
    const big = Buffer.from(zipSync({ "[Content_Types].xml": [strToU8("<Types/>"), { level: 0 }], "word/document.xml": [strToU8("<w:t>Lesson note. </w:t>".repeat(150000)), { level: 0 }] }));
    const p = await prepareAttachment("Lesson note.docx", big);
    expect(p.ok && p.finalSize <= 2 * 1024 * 1024 && p.finalSize < big.length).toBe(true);
  });
});
