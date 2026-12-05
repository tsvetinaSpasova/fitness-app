#!/usr/bin/env bash
# What the bot should do with one issue. Prints {"issue":N,"action":...}
# with action "implement" or "approve", or nothing.
#
#   classify.sh <issue> <force> [since]
#
# An owner comment counts as answered once a bot comment has seen it. Bot
# comments written after Claude read the issue carry a hidden
# `<!-- issue-bot seen: TIME -->` with the newest owner comment it read, so a
# comment he adds while Claude is working is still picked up afterwards.
# Other bot comments count as having seen everything before them.
#
# force=true, or the bot:retry label, is a retry (bot:stuck was removed, or a
# manual run for one issue): act on the owner's latest words even if the bot
# has answered them. With `since` (an ISO time), a retry is dropped if the bot
# has commented after it, because another run already handled it.
#
# Needs OWNER, GH_TOKEN and GH_REPO.
set -euo pipefail
issue=${1:?usage: classify.sh <issue> <force> [since]}
force=${2:?usage: classify.sh <issue> <force> [since]}
since=${3:-}

gh issue view "$issue" --json number,state,author,labels,comments |
  jq -c --arg a "$OWNER" --argjson force "$force" --arg since "$since" '
  def bot: .author.login | startswith("github-actions");
  def seen: (.body | capture("<!-- issue-bot seen: (?<t>[^ ]+) -->") | .t) // .createdAt;
  select(.state == "OPEN" and .author.login == $a)
  | [.labels[].name] as $l
  | [.comments[] | select(bot)] as $bot
  | ([.comments[] | select(.author.login == $a)] | last) as $owner_last
  | ([$bot[] | seen] | max) as $answered
  | def action($m): {issue: .number,
      action: (if ($l | index("bot:preview")) and ($m and ($m.body | test("^\\W*approve"; "i")))
               then "approve" else "implement" end)};
    if ($l | index("bot:stuck")) then empty
    elif $force or ($l | index("bot:retry")) then
      if $since != "" and any($bot[]; .createdAt > $since) then empty
      else action($owner_last) end
    elif ($bot | length) == 0 then action($owner_last)
    elif $owner_last and $owner_last.createdAt > $answered then action($owner_last)
    else empty end'
