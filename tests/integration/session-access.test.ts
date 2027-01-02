// ============================================================
// canReadSession — real DB grant matrix and fail-closed reads
// ============================================================

import { describe, it, expect, afterEach } from "vitest";
import { Faker, en } from "@faker-js/faker";
import { makeProfile, makeSession, makeQueueEntry } from "./factories";
import { serviceClient, truncateTracked } from "./helpers/truncate";
import { canReadSession } from "@/lib/session-access";

const faker = new Faker({ locale: [en] });
faker.seed(57001);

const DEFAULT_CLUB_ID = "00000000-0000-0000-0000-000000000001";
const MISSING_ID = "00000000-0000-4000-8000-0000000000ff";

afterEach(async () => {
  await truncateTracked();
});

describe("canReadSession against the real database", () => {
  it("grants creator, session organizer, queue-row player and active club member", async () => {
    const creator = await makeProfile({ faker });
    const session = await makeSession({ faker, organizer: creator.id });

    const coOrganizer = await makeProfile({ faker });
    const organizerInsert = await serviceClient()
      .from("session_organizers")
      .insert({ session_id: session.id, user_id: coOrganizer.id });
    if (organizerInsert.error) throw new Error(organizerInsert.error.message);

    const queued = await makeProfile({ faker });
    await makeQueueEntry({ sessionId: session.id, playerId: queued.id, status: "left" });

    const member = await makeProfile({ faker });
    const memberUpsert = await serviceClient().from("club_members").upsert(
      {
        club_id: DEFAULT_CLUB_ID,
        player_id: member.id,
        role: "member",
        is_active: true,
      },
      { onConflict: "club_id,player_id" }
    );
    if (memberUpsert.error) throw new Error(memberUpsert.error.message);

    expect(await canReadSession(creator.id, session.id)).toBe(true);
    expect(await canReadSession(coOrganizer.id, session.id)).toBe(true);
    expect(await canReadSession(queued.id, session.id)).toBe(true);
    expect(await canReadSession(member.id, session.id)).toBe(true);

    // Removing the club membership revokes the member's access again.
    const removed = await serviceClient()
      .from("club_members")
      .update({ is_active: false })
      .eq("club_id", DEFAULT_CLUB_ID)
      .eq("player_id", member.id);
    if (removed.error) throw new Error(removed.error.message);
    expect(await canReadSession(member.id, session.id)).toBe(false);
  });

  it("refuses a stranger and a missing session, and validates ids", async () => {
    const creator = await makeProfile({ faker });
    const session = await makeSession({ faker, organizer: creator.id });
    const stranger = await makeProfile({ faker });
    // Ensure no leftover active membership from a shared default club seed.
    await serviceClient().from("club_members").delete().eq("player_id", stranger.id);

    expect(await canReadSession(stranger.id, session.id)).toBe(false);
    expect(await canReadSession(creator.id, MISSING_ID)).toBe(false);
    expect(await canReadSession("not-a-uuid", session.id)).toBe(false);
    expect(await canReadSession(creator.id, "not-a-uuid")).toBe(false);
  });
});
