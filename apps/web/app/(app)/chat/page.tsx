"use client";

import { useAuth } from "@/lib/auth";
import { JarvisConsole } from "@/components/jarvis/JarvisConsole";

export default function NewChatPage() {
  const { profile } = useAuth();
  const first = profile?.displayName?.split(" ")[0];

  return <JarvisConsole firstName={first} />;
}
