# Changelog

What changed in each release of Bug Pop, in plain words. Versions follow
[semantic versioning](https://semver.org/): a new feature bumps the middle number,
a fix bumps the last one.

## v0.1.1 (2026-12-12)

- **Version in Settings.** The bottom of the Settings screen shows the version and
  build, handy for bug reports.
- This changelog.

## v0.1.0 (2026-12-12)

The first numbered release. It includes everything built so far: single player
levels 1 to 100 and Endless, saves that survive the app being closed, power-ups
(off unless you turn them on), multiplayer on one device and online, and the
Code Bugs look.

New in this release:

- **Gentler bug count.** Each level now adds exactly one bug: 4 on level 1, 5 on
  level 2, and so on up to 103 on level 100. Before, it added 4 bugs every 3
  levels and reached its most (84) at level 60.
- **Fuller top levels.** Level 100 opens with 103 bugs packed into the bottom 13
  rows, with no line of four, and the top 3 rows clear for steering.
- **Endless keeps growing until you lose.** Each round brings that level's full
  count, up to 103, and new bugs take over pieces where they need the room.
- For builders: the old bug ramp is still available as `classicBugRamp`, and an
  Endless "fly-in" option (`flyIn`, off by default) adds extra bugs mid-round past
  level 100.
- Online play from an older build is asked to update first, because the rules changed
  (game rules 3).
