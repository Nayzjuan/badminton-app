"use client";

// ============================================================
// WelcomeRecovery — paste a join link from /welcome
// ============================================================
// A registered-but-clubless player has no session picker to use. The
// organizer's join link is the only context that can move them forward,
// so let them paste it instead of being stuck on "scan the QR".

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Link2 } from "lucide-react";
import { parseJoinLinkInput } from "@/lib/join-link";

export function WelcomeRecovery() {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const parsed = parseJoinLinkInput(value, window.location.origin);
    if (!parsed) {
      setError("That doesn't look like a join link. Paste the link your organizer sent you.");
      return;
    }
    setError(null);
    router.push(parsed.path);
  }

  return (
    <form onSubmit={handleSubmit} className="w-full space-y-2 text-left">
      <label htmlFor="welcome_join_link" className="block text-sm font-semibold text-cc-t1">
        Have a join link?
      </label>
      <div className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <Link2
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-cc-t3"
            aria-hidden="true"
          />
          <input
            id="welcome_join_link"
            type="text"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              if (error) setError(null);
            }}
            placeholder="Paste your join link"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "welcome_join_link_error" : "welcome_join_link_hint"}
            className="min-h-11 w-full rounded-lg border border-input bg-background px-9 py-2.5
                       text-sm text-foreground placeholder:text-muted-foreground focus:outline-none
                       focus:ring-2 focus:ring-ring focus:ring-offset-2"
          />
        </div>
        <button
          type="submit"
          className="flex min-h-11 shrink-0 cursor-pointer items-center justify-center rounded-lg
                     bg-cc-amber px-4 py-2.5 text-sm font-semibold text-cc-btn-on-accent
                     hover:bg-cc-amber/90"
        >
          Open link
        </button>
      </div>
      {error ? (
        <p id="welcome_join_link_error" role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : (
        <p id="welcome_join_link_hint" className="text-xs text-cc-t3">
          Paste the session or club link your organizer shared with you.
        </p>
      )}
    </form>
  );
}
