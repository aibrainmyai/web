"use client";

import { useEffect, useState } from "react";
import type { AssistantModelInfo } from "@myai/shared-schemas";
import { createApiClient } from "@myai/api-client";
import { firebase } from "@/lib/firebase";
import { personaById } from "@/lib/personas";
import { Card, Notice, Spinner } from "@/components/ui";

/** A small label next to a model. Wording is fixed so it is never mistaken for a quality rating. */
function Tag({ children, tone = "muted" }: { children: string; tone?: "muted" | "warn" }) {
  const cls = tone === "warn" ? "border-primary-soft/40 text-primary-soft" : "border-border text-text-muted";
  return <span className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${cls}`}>{children}</span>;
}

const PROBLEM: Record<NonNullable<AssistantModelInfo["problem"]>, string> = {
  not_configured: "No AI service is configured on the server yet.",
  assignment_invalid: "The model chosen for this assistant is not available right now.",
  not_in_plan: "This model is not enabled for your plan.",
};

/**
 * Advanced settings: read-only view of the provider and model behind each assistant (Milestone 2).
 * Users can see the model but not change it.
 */
export function ModelInfoCard() {
  const [models, setModels] = useState<AssistantModelInfo[] | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let live = true;
    createApiClient(firebase().functions)
      .getAssistantModels()
      .then((r) => live && setModels(r.models))
      .catch(() => live && setError(true));
    return () => {
      live = false;
    };
  }, []);

  return (
    <Card className="space-y-3">
      <div>
        <h2 className="text-lg font-bold">Advanced</h2>
        <p className="text-sm text-text-muted">The AI model behind each assistant. This is set by MyAI and cannot be changed here.</p>
      </div>
      {error ? (
        <Notice tone="error">The model information could not be loaded. Please try again later.</Notice>
      ) : !models ? (
        <Spinner label="Loading model information" />
      ) : (
        <ul className="divide-y divide-border">
          {models.map((m) => {
            const persona = personaById(m.persona);
            return (
              <li key={m.persona} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                <span className="text-sm font-semibold" style={{ color: persona.palette.text }}>
                  {persona.name}
                </span>
                <span className="flex flex-wrap items-center justify-end gap-1.5 text-sm">
                  {m.modelId ? (
                    <>
                      <span className="text-text-muted">{m.providerName}</span>
                      <code className="rounded bg-surface-raised px-1.5 py-0.5 text-xs">{m.modelId}</code>
                      {m.mock && <Tag tone="warn">Mock</Tag>}
                      {m.devOnly && !m.mock && <Tag tone="warn">Development only</Tag>}
                      {m.status === "unverified" && <Tag>Unverified</Tag>}
                    </>
                  ) : (
                    <span className="text-text-muted">Not available</span>
                  )}
                </span>
                {m.problem && <p className="w-full text-xs text-danger">{PROBLEM[m.problem]}</p>}
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-xs text-text-muted">
        &ldquo;Unverified&rdquo; means the model has not yet been tested with a live account. &ldquo;Development only&rdquo; models
        never answer in the public app.
      </p>
    </Card>
  );
}
