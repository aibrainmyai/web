/**
 * Firestore document shapes (PLAN section 10). Timestamps are typed loosely as `TimestampLike`
 * so the same types work with the web SDK, React Native Firebase and the Admin SDK.
 */
export interface TimestampLike {
  toDate(): Date;
  toMillis(): number;
}

export type Role = "user" | "support" | "admin";
export type LanguageCode = "en" | "ms" | "zh" | "ta";
export type ChatMode = "chat" | "write" | "learn" | "work";
export type MessageRole = "user" | "assistant" | "system";
/** "error" marks a failed reply; it may hold the partial text that arrived before the failure. */
/** "refused": the AI provider's safety policy declined to answer (content is empty). */
export type MessageStatus = "streaming" | "complete" | "stopped" | "error" | "refused";

export const LANGUAGES: Record<LanguageCode, string> = {
  en: "English",
  ms: "Bahasa Melayu",
  zh: "中文",
  ta: "தமிழ்",
};

/** users/{uid} */
export interface UserProfile {
  displayName: string;
  photoURL: string | null;
  language: LanguageCode;
  preferredModelId: string | null;
  memoryEnabled: boolean;
  planId: string;
  role: Role;
  createdAt: TimestampLike;
  updatedAt: TimestampLike;
}

/** users/{uid}/conversations/{cid} */
export interface Conversation {
  title: string;
  modelId: string;
  mode: ChatMode;
  messageCount: number;
  /** Short preview so the list never has to read messages (PLAN section 18). */
  preview: string;
  lastMessageAt: TimestampLike;
  archived: boolean;
  /** Assistant persona that last answered (hang-tuah, hang-jebat or hang-lekir). */
  persona?: string;
  createdAt: TimestampLike;
  updatedAt: TimestampLike;
}

/** users/{uid}/conversations/{cid}/messages/{mid} */
export interface Message {
  role: MessageRole;
  content: string;
  attachmentIds: string[];
  modelId: string | null;
  /** Persona that wrote an assistant message; null on user messages. */
  persona?: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  status: MessageStatus;
  /** Only on status "refused": the provider's refusal category, or null when it gave none. */
  refusalCategory?: string | null;
  parentId: string | null;
  truncated?: boolean;
  rating: -1 | 0 | 1;
  createdAt: TimestampLike;
}

/** plans/{planId} */
export interface Plan {
  name: string;
  dailyLimits: {
    chats: number;
    drafts: number;
    images: number;
    lessons: number;
    workRuns: number;
  };
  allowedModels: string[];
  searchCap: number;
  priceMyr: number | null;
}

/** usage_records/{uid_yyyymmdd} */
export interface UsageRecord {
  uid: string;
  chats: number;
  drafts: number;
  lessons: number;
  workRuns: number;
  searches: number;
  tokensIn: number;
  tokensOut: number;
  /**
   * USD from verified pricing only. null = unavailable (some usage that day has no verified pricing).
   * Records from before Milestone 2 hold 0 because cost was not computed then.
   */
  costUsd: number | null;
  /** Per model, keyed "<provider>__<model id with unsafe characters as _>". Absent before Milestone 2. */
  byModel?: Record<string, UsageByModel>;
}

export interface UsageByModel {
  provider: string;
  modelId: string;
  /** Provider calls, including failed ones. */
  requests: number;
  tokensIn: number;
  tokensOut: number;
  /** null when the model has no verified pricing. */
  costUsd: number | null;
}

/** system_settings/public */
export interface PublicSettings {
  maintenanceMode: boolean;
  minAppVersion: string;
}

export type WithId<T> = T & { id: string };
