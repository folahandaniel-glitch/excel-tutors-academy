import type { Metadata } from "next";
import { requireStaffPage } from "@/server/http";
import { MessagesApp } from "@/components/messages/messages-app";
import { PageHeader } from "@/components/ui/primitives";

export const metadata: Metadata = { title: "Messages" };
export const dynamic = "force-dynamic";

const uuid = (v?: string) => (v && /^[0-9a-f-]{36}$/i.test(v) ? v : undefined);

export default async function MessagesPage({ searchParams }: { searchParams: Promise<{ c?: string; m?: string }> }) {
  await requireStaffPage();
  const sp = await searchParams;
  return (
    <div className="space-y-4">
      <PageHeader eyebrow="Communication" title="Messages" description="Administrators' group, PTA, class announcement groups and private chats with students and parents." />
      <MessagesApp initialConversation={uuid(sp.c)} initialMessage={uuid(sp.m)} />
    </div>
  );
}
