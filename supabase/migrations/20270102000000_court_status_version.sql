-- ============================================================
-- courts.status_version: tell a lost court release apart from a later claim
-- ============================================================
-- WHY: ending or cancelling a match frees the court with a status write.
-- If that write commits and the response is lost, the release retries.
-- Call Next (MATCHMAKING_REMATCH_DEFER on) can claim the court in that
-- gap: available -> in_use, with no match row yet. A retry that writes
-- available again cannot see the difference between "the free write
-- failed and the finished match still holds the court" and "a new start
-- already claimed it". Both rows are in_use with no in_progress match.
-- Retrying then clears the claim, and a second start can seat a match
-- on the same court.
--
-- status_version increments on every status change, including writes
-- from start_match_on_court and from the organizer close/reopen action.
-- The release reads the version, then frees the court only when that
-- version is unchanged. A claim in the gap bumps the version, so the
-- retry matches no row and leaves the claim alone.
--
-- The trigger owns the column. authenticated can UPDATE courts, so a
-- client-supplied status_version is ignored: INSERT starts at 0, and an
-- UPDATE that does not change status keeps the previous version.
-- ============================================================

ALTER TABLE public.courts
  ADD COLUMN IF NOT EXISTS status_version integer NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.courts.status_version IS
  'Increments when courts.status changes. Court release frees a court only if this value is unchanged since the read.';

CREATE OR REPLACE FUNCTION public.bump_court_status_version()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.status_version := 0;
    RETURN NEW;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.status_version := OLD.status_version + 1;
  ELSE
    NEW.status_version := OLD.status_version;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.bump_court_status_version() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_bump_court_status_version ON public.courts;
CREATE TRIGGER trg_bump_court_status_version
BEFORE INSERT OR UPDATE ON public.courts
FOR EACH ROW
EXECUTE FUNCTION public.bump_court_status_version();
