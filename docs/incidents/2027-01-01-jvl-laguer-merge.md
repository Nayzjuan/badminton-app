# JV Laguer merged into JVL (2027-01-01)

Production data fix on CHILLAX (`usxftpexoimletqmrggb`). No schema or app change.

The club asked to fold the `JV Laguer` profile into the surviving `JVL` profile, then refresh 2026 Year Wrapped. The two accounts never shared a match or a session. `JVL` is the anonymous PIN admin. `JV Laguer` was a separate Google-linked admin.

`merge_guest_play_into_profile` moved Laguer history onto JVL and deleted the Laguer profile. Keeper name, PIN, and admin role stayed on JVL. The Google auth user for the old Laguer id was left in place with no profile, so that Google sign-in no longer opens this history.

After the merge, JVL's 2026 Wrapped snapshot is 181 games, 124–57, 32 sessions, 7 active months. July is 33 and August is 34. April and June remain 0. `refresh_alltime_leaderboard` was run afterwards; the year board and all-time matview both show JVL at 181 and no Laguer row.

JVL had already launched 2026 Wrapped, so the app will not auto-open it again. The updated recap is on the existing public share path `/c/chillax/wrapped/year/2026/13323c45-6579-4663-9695-fffb19e5e979`.
