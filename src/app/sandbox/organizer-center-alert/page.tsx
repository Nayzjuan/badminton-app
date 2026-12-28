"use client";

// Sandbox preview of the Match Control center notice. Local only.

import { useState } from "react";
import { OrganizerCenterAlert } from "@/components/organizer/organizer-center-alert";
import { PausedBadge } from "@/components/organizer/paused-badge";
import { leaveAlert, pauseAlert, type OrganizerAlert } from "@/lib/organizer-alerts";

const LEAVE = leaveAlert("Alex", false, "leave:alex");
const LEAVE_DRAFT = leaveAlert("Alex", true, "leave:alex-draft");
const PAUSE_15 = pauseAlert("Alex", 1, "alex");
const PAUSE_30 = pauseAlert("Alex", 2, "alex");

const PRESETS: { id: string; label: string; alert: OrganizerAlert; remaining: number }[] = [
  { id: "leave", label: "Player left", alert: LEAVE, remaining: 1 },
  { id: "draft", label: "Left + draft cancelled", alert: LEAVE_DRAFT, remaining: 1 },
  { id: "pause15", label: "Paused 15m", alert: PAUSE_15, remaining: 1 },
  { id: "pause30", label: "Paused 30m + queued", alert: PAUSE_30, remaining: 2 },
];

export default function SandboxOrganizerCenterAlertPage() {
  const [presetId, setPresetId] = useState(PRESETS[0].id);
  const [open, setOpen] = useState(true);
  const preset = PRESETS.find((p) => p.id === presetId) ?? PRESETS[0];

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <div className="mx-auto flex max-w-3xl flex-col gap-6 px-6 py-10">
        <h1 className="text-2xl font-extrabold tracking-tight">Organizer center notice</h1>
        <p className="text-sm text-slate-400">
          This is the real Match Control card — not a corner toast. Dim backdrop, X / Escape /
          backdrop dismiss, one card at a time.
        </p>
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                setPresetId(p.id);
                setOpen(true);
              }}
              className={`rounded-full px-3 py-1.5 text-xs font-bold uppercase tracking-wide ${
                presetId === p.id ? "bg-emerald-500 text-slate-950" : "bg-slate-800 text-slate-300"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-slate-400">Match Control badges:</span>
          <PausedBadge pausedAt="2026-08-16T11:56:00.000Z" />
          <PausedBadge pausedAt="2026-08-16T11:44:00.000Z" />
          <PausedBadge pausedAt="2026-08-16T11:29:00.000Z" />
        </div>
      </div>
      <OrganizerCenterAlert
        alert={open ? preset.alert : null}
        remaining={preset.remaining}
        onDismiss={() => setOpen(false)}
      />
    </div>
  );
}
