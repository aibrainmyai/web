import { FieldValue } from "firebase-admin/firestore";
import { db } from "../firebase.js";

/**
 * users/{uid}/conversations/{cid} and its messages. Only Cloud Functions write here (firestore.rules).
 * Every function takes the owner's uid (PLAN section 9).
 */

export type Turn = { role: "user" | "assistant"; content: string };
/** "refused": the provider's safety policy declined to answer; saved with empty content and the category. */
export type AssistantStatus = "complete" | "error" | "refused";

const TITLE_CHARS = 60;
const PREVIEW_CHARS = 120;
/** Longest message text sent back to the model as history, to bound cost. */
const HISTORY_CHARS = 4000;

function convRef(uid: string, cid: string) {
  return db.collection("users").doc(uid).collection("conversations").doc(cid);
}

/** Cuts by characters, not UTF-16 units, so emoji and other surrogate pairs are not split. */
function firstChars(text: string, n: number): string {
  return Array.from(text).slice(0, n).join("");
}

export const conversationsRepo = {
  async exists(uid: string, cid: string): Promise<boolean> {
    return (await convRef(uid, cid).get()).exists;
  },

  /** The text of a saved user message, or null when there is no such user message in this conversation. */
  async userMessageText(uid: string, cid: string, mid: string): Promise<string | null> {
    const snap = await convRef(uid, cid).collection("messages").doc(mid).get();
    if (!snap.exists || snap.get("role") !== "user") return null;
    return (snap.get("content") as string | undefined) ?? null;
  },

  /**
   * The last `max` user and completed assistant messages, oldest first. Failed partial answers are left out,
   * and so is `excludeId` (the question being retried, which is sent separately).
   */
  async recentTurns(uid: string, cid: string, max: number, excludeId?: string): Promise<Turn[]> {
    const snap = await convRef(uid, cid).collection("messages").orderBy("createdAt", "desc").limit(max * 2 + 1).get();
    const turns: Turn[] = [];
    for (const d of snap.docs) {
      if (d.id === excludeId) continue;
      const role = d.get("role") as string;
      const status = d.get("status") as string;
      const content = (d.get("content") as string | undefined) ?? "";
      if (!content) continue;
      if (role === "user" || (role === "assistant" && status === "complete")) {
        turns.push({ role, content: content.slice(0, HISTORY_CHARS) });
      }
      if (turns.length === max) break;
    }
    return turns.reverse();
  },

  /**
   * Saves the user's message, creating the conversation first when `conversationId` is null.
   * The title is the first 60 characters of the question.
   */
  async addUserMessage(
    uid: string,
    input: { conversationId: string | null; question: string; modelId: string; persona: string },
  ): Promise<{ conversationId: string; messageId: string }> {
    const conv = input.conversationId
      ? convRef(uid, input.conversationId)
      : db.collection("users").doc(uid).collection("conversations").doc();
    const msg = conv.collection("messages").doc();
    const now = FieldValue.serverTimestamp();
    const batch = db.batch();
    if (!input.conversationId) {
      batch.create(conv, {
        title: firstChars(input.question, TITLE_CHARS),
        modelId: input.modelId,
        persona: input.persona,
        mode: "chat",
        messageCount: 0,
        preview: "",
        lastMessageAt: now,
        archived: false,
        createdAt: now,
        updatedAt: now,
      });
    }
    batch.create(msg, {
      role: "user",
      content: input.question,
      attachmentIds: [],
      modelId: null,
      persona: null,
      tokensIn: 0,
      tokensOut: 0,
      status: "complete",
      parentId: null,
      rating: 0,
      createdAt: now,
    });
    batch.update(conv, {
      messageCount: FieldValue.increment(1),
      preview: firstChars(input.question, PREVIEW_CHARS),
      lastMessageAt: now,
      updatedAt: now,
    });
    await batch.commit();
    return { conversationId: conv.id, messageId: msg.id };
  },

  /** Saves the assistant's answer. `status: "error"` keeps the partial text of a stream that failed. */
  async addAssistantMessage(
    uid: string,
    cid: string,
    input: {
      parentId: string;
      content: string;
      status: AssistantStatus;
      /** Only with status "refused": the provider's refusal category, if it gave one. */
      refusalCategory?: string | null;
      modelId: string;
      persona: string;
      tokensIn: number;
      tokensOut: number;
    },
  ): Promise<void> {
    const conv = convRef(uid, cid);
    const now = FieldValue.serverTimestamp();
    const batch = db.batch();
    batch.create(conv.collection("messages").doc(), {
      role: "assistant",
      content: input.content,
      attachmentIds: [],
      modelId: input.modelId,
      persona: input.persona,
      tokensIn: input.tokensIn,
      tokensOut: input.tokensOut,
      status: input.status,
      ...(input.status === "refused" ? { refusalCategory: input.refusalCategory ?? null } : {}),
      parentId: input.parentId,
      rating: 0,
      createdAt: now,
    });
    batch.update(conv, {
      messageCount: FieldValue.increment(1),
      // A refusal has no text; the preview keeps showing the question.
      ...(input.content ? { preview: firstChars(input.content, PREVIEW_CHARS) } : {}),
      persona: input.persona,
      lastMessageAt: now,
      updatedAt: now,
    });
    await batch.commit();
  },
};
