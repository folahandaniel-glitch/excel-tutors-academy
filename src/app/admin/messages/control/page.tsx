import type { Metadata } from "next";
import Link from "next/link";
import { requireStaffPage } from "@/server/http";
import { getSetting } from "@/server/settings";
import { q } from "@/server/raw-sql";
import { ensureGroups, isDeveloper } from "@/server/services/messages";
import type { AutoRule } from "@/core/messages-policy";
import { ActionForm, CheckboxField, SubmitButton, TextAreaField, TextField } from "@/components/ui/form";
import { Badge, buttonClass, Card, EmptyState, inputClass, PageHeader, Stat, Table, Td, Th } from "@/components/ui/primitives";
import {
  addMemberAction, archiveGroupAction, createGroupAction, deleteGroupAction, groupIconAction, liftPauseAction, memberAction, pauseAction, purgeAction,
  reportAction, saveMessagesSettingsAction, syncAction, updateGroupAction,
} from "./actions";

export const metadata: Metadata = { title: "Messages control centre" };
export const dynamic = "force-dynamic";

const TABS = [["groups", "Groups"], ["reports", "Reports"], ["flags", "Blocked messages"], ["pauses", "Paused accounts"], ["settings", "Rules & settings"]] as const;
const when = (d: unknown) => new Intl.DateTimeFormat("en-NG", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" }).format(new Date(String(d)));
const ROLE: Record<string, string> = { SUPER_ADMIN: "Developer", ADMIN: "Administrator", TEACHER: "Teacher", PARENT: "Parent", STUDENT: "Student" };

function ruleText(r: AutoRule, classes: Map<string, string>) {
  if (r.kind === "staff") return "Automatic: all administrators";
  if (r.kind === "staff_parents") return "Automatic: all administrators and all parents";
  if (r.kind === "class") return `Automatic: ${classes.get(r.classId) ?? "class"} students, with the administrators`;
  return "Members added by hand";
}

function RuleFields({ rule, classes }: { rule?: AutoRule; classes: { id: string; name: string }[] }) {
  const k = rule?.kind ?? "manual";
  return (
    <fieldset className="rounded-2xl border border-line p-3 text-sm">
      <legend className="px-2 font-bold text-navy-800">Who belongs</legend>
      {[["manual", "Only people added by hand"], ["staff", "All administrators, automatically"], ["staff_parents", "All administrators and all parents, automatically"], ["class", "One class (its students and the administrators), automatically"]].map(([v, l]) => (
        <label key={v} className="flex items-center gap-2 py-0.5"><input type="radio" name="rule" value={v} defaultChecked={k === v} className="accent-royal-600" /> {l}</label>
      ))}
      <label className="mt-2 block">Class
        <select name="classId" className={`${inputClass} mt-1`} defaultValue={rule?.kind === "class" ? rule.classId : ""}><option value="">Choose a class</option>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
      </label>
    </fieldset>
  );
}

function Hidden(p: Record<string, string>) {
  return <>{Object.entries(p).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}</>;
}

export default async function MessagesControl({ searchParams }: { searchParams: Promise<{ tab?: string; group?: string }> }) {
  const s = await requireStaffPage("messages.moderate");
  const sp = await searchParams;
  const dev = isDeveloper(s.actor);
  const schoolId = s.user.schoolId;
  await ensureGroups(schoolId);
  const groupId = sp.group && /^[0-9a-f-]{36}$/i.test(sp.group) ? sp.group : null;
  const tab = groupId ? "group" : (TABS.find(([k]) => k === sp.tab)?.[0] ?? "groups");
  const classes = (await q`SELECT id, name FROM classes WHERE school_id = ${schoolId} AND archived_at IS NULL ORDER BY sort_order, name`).map((c) => ({ id: c.id as string, name: c.name as string }));
  const classMap = new Map(classes.map((c) => [c.id, c.name]));
  const [c] = await q`SELECT (SELECT count(*)::int FROM msg_reports WHERE school_id = ${schoolId} AND status = 'OPEN') AS reports,
                             (SELECT count(*)::int FROM msg_flags WHERE school_id = ${schoolId} AND created_at > now() - interval '24 hours') AS flags,
                             (SELECT count(*)::int FROM msg_messages m JOIN msg_conversations x ON x.id = m.conversation_id WHERE x.school_id = ${schoolId} AND m.created_at > now() - interval '24 hours') AS today,
                             (SELECT count(DISTINCT user_id)::int FROM forum_suspensions WHERE school_id = ${schoolId} AND lifted_at IS NULL AND (until IS NULL OR until > now())) AS paused`;
  return (
    <div className="space-y-6">
      <PageHeader eyebrow="Communication" title="Messages control centre" description="Groups, membership, reports and the rules for Messages. The Developer sets the rules; moderators are the administrators the Developer gives the “Moderate Messages” permission in Roles & Permissions." actions={<Link href="/admin/messages" className={buttonClass("secondary")}>Open Messages</Link>} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Messages (24 hours)" value={c.today} />
        <Stat label="Refused by the rules (24 hours)" value={c.flags} tone="gold" />
        <Stat label="Open reports" value={c.reports} tone={c.reports ? "red" : "royal"} />
        <Stat label="Paused accounts" value={c.paused} tone="green" />
      </div>
      <nav className="flex flex-wrap gap-2" aria-label="Sections">
        {TABS.filter(([k]) => dev || k !== "settings").map(([k, l]) => (
          <Link key={k} href={`?tab=${k}`} className={`rounded-full px-4 py-1.5 text-sm font-semibold ${tab === k ? "bg-royal-600 text-white" : "bg-royal-50 text-navy-800"}`}>{l}</Link>
        ))}
      </nav>
      {tab === "group" && groupId && <GroupPage id={groupId} schoolId={schoolId} dev={dev} classes={classes} classMap={classMap} />}
      {tab === "groups" && <Groups schoolId={schoolId} classes={classes} classMap={classMap} />}
      {tab === "reports" && <Reports schoolId={schoolId} />}
      {tab === "flags" && <Flags schoolId={schoolId} />}
      {tab === "pauses" && <Pauses schoolId={schoolId} />}
      {tab === "settings" && dev && <Settings schoolId={schoolId} />}
    </div>
  );
}

async function Groups({ schoolId, classes, classMap }: { schoolId: string; classes: { id: string; name: string }[]; classMap: Map<string, string> }) {
  const groups = await q`SELECT c.*, (SELECT count(*)::int FROM msg_members m WHERE m.conversation_id = c.id AND NOT m.removed) AS members, (SELECT count(*)::int FROM msg_messages z WHERE z.conversation_id = c.id) AS msgs
                         FROM msg_conversations c WHERE c.school_id = ${schoolId} AND c.kind = 'GROUP' ORDER BY c.archived, (c.key LIKE 'class:%'), c.name`;
  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_380px]">
      <Card className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-navy-800">Groups ({groups.length})</h2>
          <ActionForm action={syncAction}><SubmitButton size="sm" variant="secondary" pendingText="Updating…">Update automatic membership</SubmitButton></ActionForm>
        </div>
        <p className="mt-1 text-sm text-muted">Administrators, parents and students join their groups automatically the first time they open Messages. The button updates everyone at once.</p>
        <ul className="mt-3 divide-y divide-line">
          {groups.map((g) => (
            <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
              <div className="min-w-0"><Link href={`?group=${g.id}`} className="font-semibold text-royal-700 hover:underline">{g.name}</Link> {g.archived && <Badge tone="amber">Archived</Badge>} {g.admins_only_post && <Badge tone="blue">Administrators post</Badge>}
                <p className="text-xs text-muted">{ruleText(g.rule as AutoRule, classMap)} · {g.members} members · {g.msgs} messages</p></div>
              <Link href={`?group=${g.id}`} className={buttonClass("secondary", "sm")}>Manage</Link>
            </li>
          ))}
        </ul>
      </Card>
      <Card className="p-5">
        <h2 className="text-lg font-bold text-navy-800">Create a group</h2>
        <ActionForm action={createGroupAction} resetOnSuccess className="mt-3 space-y-3">
          <TextField label="Name" name="name" required maxLength={80} />
          <TextAreaField label="Purpose" name="description" rows={2} maxLength={400} />
          <RuleFields classes={classes} />
          <CheckboxField label="Only administrators post (announcement group)" name="adminsOnly" />
          <SubmitButton>Create group</SubmitButton>
        </ActionForm>
      </Card>
    </div>
  );
}

async function GroupPage({ id, schoolId, dev, classes, classMap }: { id: string; schoolId: string; dev: boolean; classes: { id: string; name: string }[]; classMap: Map<string, string> }) {
  const [g] = await q`SELECT * FROM msg_conversations WHERE id = ${id} AND school_id = ${schoolId} AND kind = 'GROUP'`;
  if (!g) return <Card><EmptyState title="Group not found" /></Card>;
  const members = await q`SELECT u.id, u.first_name, u.last_name, u.email, u.user_type, m.role, m.source, m.removed FROM msg_members m JOIN users u ON u.id = m.user_id
                          WHERE m.conversation_id = ${id} ORDER BY m.removed, (u.user_type IN ('SUPER_ADMIN','ADMIN','TEACHER')) DESC, m.role, u.first_name LIMIT 3000`;
  const active = members.filter((m) => !m.removed), removed = members.filter((m) => m.removed);
  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_380px]">
      <Card className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-lg font-bold text-navy-800">{g.name} {g.archived && <Badge tone="amber">Archived</Badge>}</h2><Link href="?tab=groups" className={buttonClass("secondary", "sm")}>All groups</Link></div>
        <p className="text-sm text-muted">{ruleText(g.rule as AutoRule, classMap)} · {active.length} members</p>
        <Table>
          <thead><tr><Th>Member</Th><Th>Role</Th><Th>How</Th><Th className="text-right">Action</Th></tr></thead>
          <tbody>{active.map((m) => (
            <tr key={m.id}>
              <Td>{m.first_name} {m.last_name}<span className="block text-xs text-muted">{m.email}</span></Td>
              <Td>{ROLE[m.user_type]}{m.role === "ADMIN" && <> · <Badge tone="blue">Group admin</Badge></>}</Td>
              <Td>{m.source === "AUTO" ? "Automatic" : "Added"}</Td>
              <Td className="text-right"><div className="flex justify-end gap-1">
                {!["STUDENT", "PARENT"].includes(m.user_type) && <ActionForm action={memberAction}><Hidden id={id} user={m.id} what={m.role === "ADMIN" ? "member" : "admin"} /><SubmitButton size="sm" variant="secondary">{m.role === "ADMIN" ? "Remove admin" : "Make admin"}</SubmitButton></ActionForm>}
                {(m.user_type !== "SUPER_ADMIN" || dev) && <ActionForm action={memberAction}><Hidden id={id} user={m.id} what="remove" /><SubmitButton size="sm" variant="danger-outline">Remove</SubmitButton></ActionForm>}
              </div></Td>
            </tr>))}</tbody>
        </Table>
        {removed.length > 0 && <>
          <h3 className="mt-5 text-sm font-bold text-navy-800">Removed (automatic rules will not add them back)</h3>
          <ul className="mt-1 divide-y divide-line text-sm">{removed.map((m) => <li key={m.id} className="flex items-center justify-between py-1.5"><span>{m.first_name} {m.last_name}</span><ActionForm action={memberAction}><Hidden id={id} user={m.id} what="restore" /><SubmitButton size="sm" variant="secondary">Restore</SubmitButton></ActionForm></li>)}</ul>
        </>}
      </Card>
      <div className="space-y-5">
        <Card className="p-5">
          <h3 className="font-bold text-navy-800">Group details</h3>
          <ActionForm action={updateGroupAction} className="mt-3 space-y-3">
            <Hidden id={id} />
            <TextField label="Name" name="name" defaultValue={g.name} required maxLength={80} />
            <TextAreaField label="Purpose" name="description" defaultValue={g.description} rows={2} maxLength={400} />
            <RuleFields rule={g.rule as AutoRule} classes={classes} />
            <CheckboxField label="Only administrators post" name="adminsOnly" defaultChecked={g.admins_only_post} />
            <SubmitButton>Save</SubmitButton>
          </ActionForm>
        </Card>
        <Card className="p-5">
          <h3 className="font-bold text-navy-800">Add a member</h3>
          <ActionForm action={addMemberAction} resetOnSuccess className="mt-2 space-y-2"><Hidden id={id} /><TextField label="E-mail address" name="email" type="email" required /><SubmitButton size="sm">Add</SubmitButton></ActionForm>
        </Card>
        <Card className="p-5">
          <h3 className="font-bold text-navy-800">Icon</h3>
          <ActionForm action={groupIconAction} className="mt-2 space-y-2"><Hidden id={id} /><input type="file" name="icon" accept=".png,.jpg,.jpeg,.webp" className={inputClass} /><SubmitButton size="sm" variant="secondary">Upload icon</SubmitButton></ActionForm>
        </Card>
        <Card className="p-5">
          <h3 className="font-bold text-navy-800">{g.archived ? "Restore" : "Archive"}</h3>
          <p className="text-sm text-muted">{g.archived ? "Members can post again." : "Archiving keeps every message and makes the group read-only."}</p>
          <ActionForm action={archiveGroupAction} className="mt-2"><Hidden id={id} on={g.archived ? "0" : "1"} /><SubmitButton size="sm" variant="secondary">{g.archived ? "Restore group" : "Archive group"}</SubmitButton></ActionForm>
        </Card>
        {dev && <Card className="p-5">
          <h3 className="font-bold text-danger-600">Delete group</h3>
          <p className="text-sm text-muted">Permanently deletes the group and all its messages. A deleted default group is not recreated.</p>
          <ActionForm action={deleteGroupAction} redirectTo="/admin/messages/control?tab=groups" className="mt-2 space-y-2"><Hidden id={id} /><TextField label="Type DELETE to confirm" name="confirm" /><SubmitButton size="sm" variant="danger">Delete permanently</SubmitButton></ActionForm>
        </Card>}
      </div>
    </div>
  );
}

async function Reports({ schoolId }: { schoolId: string }) {
  const rows = await q`SELECT r.*, u.first_name, u.last_name, c.name AS conv, c.kind, m.sender_id, su.first_name AS s_first, su.last_name AS s_last, su.user_type AS s_type, m.deleted_at
                       FROM msg_reports r LEFT JOIN users u ON u.id = r.reporter_id LEFT JOIN msg_conversations c ON c.id = r.conversation_id
                       LEFT JOIN msg_messages m ON m.id = r.message_id LEFT JOIN users su ON su.id = m.sender_id
                       WHERE r.school_id = ${schoolId} ORDER BY (r.status = 'OPEN') DESC, r.created_at DESC LIMIT 200`;
  if (!rows.length) return <Card><EmptyState title="No reports" description="Messages that members report appear here." /></Card>;
  return (
    <Card className="p-5"><ul className="divide-y divide-line">{rows.map((r) => (
      <li key={r.id} className="py-3">
        <p className="text-xs text-muted">{when(r.created_at)} · reported by {r.first_name} {r.last_name} · in {r.kind === "DIRECT" ? "a private chat" : r.conv} · <Badge tone={r.status === "OPEN" ? "red" : "green"}>{r.status}</Badge></p>
        <p className="mt-1 text-sm"><b>{r.s_first} {r.s_last}</b> <span className="text-xs text-muted">({ROLE[r.s_type] ?? ""})</span>: {r.snapshot || "(attachment)"} {r.deleted_at && <Badge tone="amber">deleted</Badge>}</p>
        <p className="text-sm text-muted">Reason: {r.reason}</p>
        {r.status === "OPEN" && <div className="mt-2 flex flex-wrap gap-2">
          <ActionForm action={reportAction}><Hidden id={r.id} what="delete" /><SubmitButton size="sm" variant="danger">Remove message</SubmitButton></ActionForm>
          <ActionForm action={reportAction}><Hidden id={r.id} what="dismiss" /><SubmitButton size="sm" variant="secondary">Dismiss</SubmitButton></ActionForm>
          {r.sender_id && r.s_type !== "SUPER_ADMIN" && <ActionForm action={pauseAction}><Hidden user={r.sender_id} hours="24" reason="Paused after a reported message." /><SubmitButton size="sm" variant="danger-outline">Pause sender 24 hours</SubmitButton></ActionForm>}
          {r.conversation_id && <Link className={buttonClass("secondary", "sm")} href={`/admin/messages?c=${r.conversation_id}&m=${r.message_id ?? ""}`}>Open conversation</Link>}
        </div>}
      </li>))}</ul></Card>
  );
}

async function Flags({ schoolId }: { schoolId: string }) {
  const rows = await q`SELECT f.*, u.first_name, u.last_name, u.user_type FROM msg_flags f LEFT JOIN users u ON u.id = f.user_id WHERE f.school_id = ${schoolId} ORDER BY f.created_at DESC LIMIT 300`;
  if (!rows.length) return <Card><EmptyState title="Nothing refused yet" description="Messages refused by the rules (foul language, insults, flirting, contact details, addresses, links) are listed here. They were never delivered." /></Card>;
  return (
    <Card className="p-5">
      <p className="text-sm text-muted">These messages were refused before delivery. Repeated refusals pause the sender automatically (see Rules & settings).</p>
      <Table><thead><tr><Th>When</Th><Th>Who</Th><Th>Rule</Th><Th>Text</Th></tr></thead>
        <tbody>{rows.map((f) => <tr key={f.id}><Td className="whitespace-nowrap">{when(f.created_at)}</Td><Td>{f.first_name} {f.last_name}<span className="block text-xs text-muted">{ROLE[f.user_type] ?? ""}</span></Td><Td><Badge tone="red">{f.category}</Badge></Td><Td className="max-w-md">{f.excerpt}</Td></tr>)}</tbody></Table>
    </Card>
  );
}

async function Pauses({ schoolId }: { schoolId: string }) {
  const rows = await q`SELECT DISTINCT ON (s.user_id) s.user_id, s.reason, s.until, s.created_at, u.first_name, u.last_name, u.user_type FROM forum_suspensions s JOIN users u ON u.id = s.user_id
                       WHERE s.school_id = ${schoolId} AND s.lifted_at IS NULL AND (s.until IS NULL OR s.until > now()) ORDER BY s.user_id, s.created_at DESC`;
  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_380px]">
      <Card className="p-5"><h2 className="text-lg font-bold text-navy-800">Paused accounts</h2>
        <p className="text-sm text-muted">A pause covers the whole Community: the forum, the parent community and Messages. Paused people can still read.</p>
        {rows.length === 0 ? <p className="mt-3 text-sm text-muted">Nobody is paused.</p> : <ul className="mt-3 divide-y divide-line text-sm">{rows.map((r) => (
          <li key={r.user_id} className="flex flex-wrap items-center justify-between gap-2 py-2"><span><b>{r.first_name} {r.last_name}</b> <span className="text-xs text-muted">{ROLE[r.user_type]}</span><span className="block text-xs text-muted">{r.until ? `until ${when(r.until)}` : "until lifted"} · {r.reason}</span></span>
            <ActionForm action={liftPauseAction}><Hidden user={r.user_id} /><SubmitButton size="sm" variant="secondary">Lift</SubmitButton></ActionForm></li>))}</ul>}
      </Card>
      <Card className="p-5"><h2 className="text-lg font-bold text-navy-800">Pause someone</h2>
        <ActionForm action={pauseAction} resetOnSuccess className="mt-3 space-y-3"><TextField label="E-mail address" name="email" type="email" required /><TextField label="Hours (0 = until lifted)" name="hours" type="number" defaultValue={24} min={0} /><TextField label="Reason (shown to them)" name="reason" maxLength={200} /><SubmitButton variant="danger">Pause</SubmitButton></ActionForm>
      </Card>
    </div>
  );
}

async function Settings({ schoolId }: { schoolId: string }) {
  const s = await getSetting(schoolId, "messages");
  const mods = await q`SELECT u.first_name, u.last_name, u.email FROM users u WHERE u.school_id = ${schoolId} AND u.status = 'ACTIVE' AND u.user_type <> 'SUPER_ADMIN'
                       AND EXISTS (SELECT 1 FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id WHERE ur.user_id = u.id AND rp.permission_key = 'messages.moderate') ORDER BY u.first_name`;
  return (
    <div className="space-y-5">
      <ActionForm action={saveMessagesSettingsAction} className="space-y-5">
        <div className="grid gap-5 lg:grid-cols-2">
          <Card className="space-y-3 p-5"><h2 className="text-lg font-bold text-navy-800">Who can talk to whom</h2>
            <CheckboxField label="Messages switched on" name="enabled" defaultChecked={s.enabled} />
            <CheckboxField label="Administrators can message each other privately" name="staffStaff" defaultChecked={s.staffStaff} />
            <CheckboxField label="Parents can message the administration privately" name="parentStaff" defaultChecked={s.parentStaff} />
            <label className="block text-sm font-medium text-navy-800">Students and the administration
              <select name="studentStaff" defaultValue={s.studentStaff} className={`${inputClass} mt-1`}><option value="ALL_STAFF">Students can message administrators privately</option><option value="OFF">No private messages between students and administrators</option></select></label>
            <CheckboxField label="Students can post in their class group" name="studentsPostInClassGroups" defaultChecked={s.studentsPostInClassGroups} hint="Off: administrators post announcements and students read and react." />
            <CheckboxField label="Parents can post in the PTA group" name="parentsPostInPta" defaultChecked={s.parentsPostInPta} />
            <p className="text-xs text-muted">Never possible: student to student, parent to parent, or a parent to someone else&apos;s child. Anyone can always reach you and the moderators.</p>
          </Card>
          <Card className="space-y-3 p-5"><h2 className="text-lg font-bold text-navy-800">Features and retention</h2>
            <CheckboxField label="Attachments (PDF, Office, images; 2 MB after lossless optimisation)" name="attachments" defaultChecked={s.attachments} />
            <CheckboxField label="Voice notes (up to 3 minutes, 2 MB)" name="voiceNotes" defaultChecked={s.voiceNotes} />
            <CheckboxField label="Show online status and last seen" name="showLastSeen" defaultChecked={s.showLastSeen} />
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField label="Edit window (minutes)" name="editWindowMin" type="number" min={0} defaultValue={s.editWindowMin} />
              <TextField label="Delete window (minutes)" name="deleteWindowMin" type="number" min={0} defaultValue={s.deleteWindowMin} />
              <TextField label="Keep deleted messages (days)" name="retentionDays" type="number" min={30} defaultValue={s.retentionDays} />
              <TextField label="Refusals in 24 hours before an automatic pause (0 = never)" name="autoPauseAfter" type="number" min={0} defaultValue={s.autoPauseAfter} />
            </div>
          </Card>
        </div>
        <Card className="space-y-3 p-5"><h2 className="text-lg font-bold text-navy-800">Content rules</h2>
          <p className="text-sm text-muted">Always refused: foul language and insults (English, Pidgin and Yoruba), romantic or sexual advances, phone numbers, e-mail addresses, home addresses and locations, social-media handles and other apps, and links outside the approved websites. The blocked-words list is shared with the forum: edit it in <Link href="/admin/forum?tab=settings" className="font-semibold text-royal-600 hover:underline">Student Forum → Rules & settings</Link>.</p>
          <div className="grid gap-3 md:grid-cols-2">
            <TextAreaField label="Allowed exceptions (words wrongly refused in your context)" name="allowedWords" defaultValue={s.allowedWords} rows={4} />
            <TextAreaField label="Approved websites (links to these are allowed)" name="allowedDomains" defaultValue={s.allowedDomains} rows={4} hint="Comma or line separated, e.g. youtube.com. The academy's own site is always allowed." />
          </div>
          <p className="text-sm text-muted">Attachments are checked by type and content; Office files with macros, ActiveX, embedded programs or remote templates, and PDFs with scripts, launch actions or embedded files are refused. No commercial antivirus engine is connected.</p>
        </Card>
        <SubmitButton>Save rules</SubmitButton>
      </ActionForm>
      <Card className="p-5"><h2 className="text-lg font-bold text-navy-800">Moderators</h2>
        <p className="text-sm text-muted">Give an administrator a role with the “Moderate Messages” permission in <Link href="/admin/roles" className="font-semibold text-royal-600 hover:underline">Roles & Permissions</Link>. Moderators manage groups, reports and pauses; they cannot change these rules or delete groups.</p>
        {mods.length ? <ul className="mt-2 text-sm">{mods.map((m) => <li key={m.email}>{m.first_name} {m.last_name} <span className="text-muted">({m.email})</span></li>)}</ul> : <p className="mt-2 text-sm text-muted">Only you control Messages at the moment.</p>}
      </Card>
      <Card className="p-5"><h2 className="text-lg font-bold text-navy-800">Erase expired deleted messages</h2><p className="text-sm text-muted">Runs automatically; use this to run it now.</p>
        <ActionForm action={purgeAction} className="mt-2"><SubmitButton size="sm" variant="secondary">Run now</SubmitButton></ActionForm></Card>
    </div>
  );
}
