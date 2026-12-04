import type { Metadata } from "next";
import { requireStudentPage } from "@/server/http";
import { MessagesApp } from "@/components/messages/messages-app";
import { PageHeader } from "@/components/ui/primitives";

export const metadata: Metadata = { title: "Messages" };
export const dynamic = "force-dynamic";

const uuid = (v?: string) => (v && /^[0-9a-f-]{36}$/i.test(v) ? v : undefined);

export default async function MessagesPage({ searchParams }: { searchParams: Promise<{ c?: string; m?: string }> }) {
  await requireStudentPage();
  const sp = await searchParams;
  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Community" title="Messages" description="Your class announcement group and private chats with the academy's administration. Moderated: no contact details, links or unkind words." />
      <MessagesApp initialConversation={uuid(sp.c)} initialMessage={uuid(sp.m)} />
    </div>
  );
}
