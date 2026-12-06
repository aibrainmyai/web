"use client";

import { useParams } from "next/navigation";
import { useAuth } from "@/lib/auth";
import { JarvisConsole } from "@/components/jarvis/JarvisConsole";

/** A saved conversation: loads its messages and continues the thread. */
export default function ChatPage() {
  const { id } = useParams<{ id: string }>();
  const { profile } = useAuth();
  const first = profile?.displayName?.split(" ")[0];

  // Keyed by id so moving between conversations starts from a clean state.
  return <JarvisConsole key={id} conversationId={id} firstName={first} />;
}
