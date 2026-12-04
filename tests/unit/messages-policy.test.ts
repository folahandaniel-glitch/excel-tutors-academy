import { describe, expect, it } from "vitest";
import { canDirect, checkMessage, DEFAULT_GROUPS, parseMentions, plainText, qualifies } from "@/core/messages-policy";
import { SETTING_DEFAULTS } from "@/server/settings";

const P = SETTING_DEFAULTS.messages;
const u = (id: string, userType: string) => ({ id, userType });
const rule = (k: string) => DEFAULT_GROUPS.find((g) => g.key === k)!.rule;
const opts = { blockedWords: SETTING_DEFAULTS.forum.blockedWords, allowedWords: "", allowedDomains: ["youtube.com"] };

describe("Messages groups", () => {
  it("creates Administrators and PTA", () => expect(DEFAULT_GROUPS.map((g) => g.key)).toEqual(["admins", "pta"]));
  it("puts every administrator and every parent in PTA, never students", () => {
    for (const t of ["ADMIN", "TEACHER", "SUPER_ADMIN", "PARENT"]) expect(qualifies({ id: "x", userType: t, classId: null }, rule("pta")), t).toBe(true);
    expect(qualifies({ id: "x", userType: "STUDENT", classId: "c1" }, rule("pta"))).toBe(false);
  });
  it("keeps students and parents out of the administrators' group", () => {
    expect(qualifies({ id: "x", userType: "PARENT", classId: null }, rule("admins"))).toBe(false);
    expect(qualifies({ id: "x", userType: "STUDENT", classId: null }, rule("admins"))).toBe(false);
  });
  it("class groups hold that class's students with the administrators", () => {
    const r = { kind: "class" as const, classId: "c1" };
    expect(qualifies({ id: "s", userType: "STUDENT", classId: "c1" }, r)).toBe(true);
    expect(qualifies({ id: "s", userType: "STUDENT", classId: "c2" }, r)).toBe(false);
    expect(qualifies({ id: "a", userType: "ADMIN", classId: null }, r)).toBe(true);
    expect(qualifies({ id: "p", userType: "PARENT", classId: null }, r)).toBe(false);
  });
});

describe("private chat policy", () => {
  it("never allows student↔student, parent↔parent or parent↔student", () => {
    expect(canDirect(u("a", "STUDENT"), u("b", "STUDENT"), P)).toBe(false);
    expect(canDirect(u("a", "PARENT"), u("b", "PARENT"), P)).toBe(false);
    expect(canDirect(u("a", "PARENT"), u("b", "STUDENT"), P)).toBe(false);
    expect(canDirect(u("a", "PARENT"), u("b", "STUDENT"), P, { a: true, b: true })).toBe(false);
  });
  it("lets students and parents reach the administration, as the Developer sets", () => {
    expect(canDirect(u("s", "STUDENT"), u("a", "ADMIN"), P)).toBe(true);
    expect(canDirect(u("p", "PARENT"), u("a", "TEACHER"), P)).toBe(true);
    expect(canDirect(u("s", "STUDENT"), u("a", "ADMIN"), { ...P, studentStaff: "OFF" })).toBe(false);
    expect(canDirect(u("p", "PARENT"), u("a", "ADMIN"), { ...P, parentStaff: false })).toBe(false);
  });
  it("the Developer and moderators can always be reached", () => {
    expect(canDirect(u("s", "STUDENT"), u("d", "SUPER_ADMIN"), { ...P, studentStaff: "OFF" })).toBe(true);
    expect(canDirect(u("p", "PARENT"), u("m", "ADMIN"), { ...P, parentStaff: false }, { b: true })).toBe(true);
    expect(canDirect(u("a", "ADMIN"), u("a", "ADMIN"), P)).toBe(false);
  });
});

describe("one content check for Messages", () => {
  const blocked = (t: string, o = opts) => { const r = checkMessage(t, o); return r.ok ? null : r.category; };
  it("allows ordinary academy conversation and mentions", () => {
    expect(blocked(`Good evening @[Ada Okafor](11111111-1111-1111-1111-111111111111), the SS3 mock holds on 2026-12-12 at 10:00.`)).toBeNull();
    expect(blocked("Please revise quadratic equations before Friday.")).toBeNull();
    expect(blocked("Fees for the term are ₦150,000; pay by 12/01/2027 at 09:30.")).toBeNull();
    expect(blocked("Watch https://www.youtube.com/watch?v=abc for the lesson.")).toBeNull();
  });
  it("uses the forum filter: contact details, addresses, social handles, blocked words", () => {
    expect(blocked("my number is 0803 123 4567")).toBe("phone");
    expect(blocked("I live at 12 Ring Road")).toBe("address");
    expect(blocked("follow me @ade_cool")).toBe("social");
    expect(blocked("who wants to try betting tonight")).toBe("blocked_word");
  });
  it("adds foul language, insults, flirting and unapproved links", () => {
    expect(blocked("you are stupid!")).toBe("insult");
    expect(blocked("I love you")).toBe("inappropriate");
    expect(blocked("see bit.ly/xyz")).toBe("link");
    expect(blocked("f u c k")).not.toBeNull();
    expect(blocked("you be werey")).not.toBeNull();
  });
  it("honours the Developer's exceptions", () => {
    expect(blocked("you are a fool", { ...opts, allowedWords: "fool" })).toBeNull();
  });
  it("keeps only real members as mentions", () => {
    const a = "11111111-1111-1111-1111-111111111111", b = "22222222-2222-2222-2222-222222222222";
    expect(parseMentions(`hi @[Ada](${a}) @[Eve](${b})`, new Set([a]))).toEqual([a]);
    expect(plainText(`hi @[Ada](${a})`)).toBe("hi @Ada");
  });
});
