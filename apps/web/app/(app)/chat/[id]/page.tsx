"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { collection, doc, onSnapshot, orderBy, query } from "firebase/firestore";
import type { Conversation, Message, WithId } from "@myai/shared-types";
import { firebase } from "@/lib/firebase";
import { useAuth } from "@/lib/auth";
import { Composer } from "@/components/app/Composer";
import { JarvisMessage } from "@/components/jarvis/JarvisMessage";
import { JarvisStatus } from "@/components/jarvis/JarvisStatus";
import { Notice, Spinner } from "@/components/ui";

export default function ChatPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const [conv, setConv] = useState<Conversation | null | undefined>(undefined);
  const [messages, setMessages] = useState<WithId<Message>[]>([]);

  useEffect(() => {
    if (!user || !id) return;
    const { db } = firebase();
    const convRef = doc(db, "users", user.uid, "conversations", id);
    const unsubConv = onSnapshot(
      convRef,
      (s) => setConv(s.exists() ? (s.data() as Conversation) : null),
      () => setConv(null),
    );
    const unsubMsgs = onSnapshot(
      query(collection(convRef, "messages"), orderBy("createdAt", "asc")),
      (s) => setMessages(s.docs.map((d) => ({ id: d.id, ...(d.data() as Message) }))),
      () => setMessages([]),
    );
    return () => {
      unsubConv();
      unsubMsgs();
    };
  }, [user, id]);

  if (conv === undefined) return <Spinner label="Loading conversation" />;
  if (conv === null)
    return (
      <div className="mx-auto max-w-xl p-8">
        <Notice tone="error">This conversation does not exist or was deleted.</Notice>
      </div>
    );

  return (
    <div className="relative flex min-h-full flex-1 flex-col">
      <div className="pointer-events-none absolute inset-0 jarvis-scan" aria-hidden />
      <header className="border-b border-jarvis/15 px-4 py-3">
        <div className="mx-auto max-w-3xl space-y-2">
          <JarvisStatus />
          <h1 className="truncate font-bold">{conv.title || "Untitled briefing"}</h1>
        </div>
      </header>
      <div className="mx-auto w-full max-w-3xl flex-1 space-y-5 px-4 py-6">
        {messages.map((m) => (
          <JarvisMessage
            key={m.id}
            role={m.role === "system" ? "assistant" : m.role}
            content={m.content}
            status={m.status}
          />
        ))}
      </div>
      <div className="sticky bottom-0">
        <Composer />
      </div>
    </div>
  );
}
