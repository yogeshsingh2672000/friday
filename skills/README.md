# Skills

Each `.md` file here teaches Friday how to handle one kind of request. To add your own, copy one of them and edit it, or put it in `.data/skills/`, which git ignores. A file there with the same name replaces the one here, and changes are picked up while Friday runs.

A skill is only instructions. It cannot run code, add a tool, or read personal data without your permission.

```
---
title: Shown on screen
description: What it is for
example: Something to say to try it
icon: chat
triggers: words that start it, separated by commas
stays: yes
talks: yes
any language: yes
---
Instructions for Friday.
```

- `triggers`: when one of these is said, the skill starts at once. Without triggers Friday can still open it by name.
- `stays`: keeps it on, with its name on screen, until you stop it. Otherwise it is used for that request and a few follow-ups.
- `talks`: offers a button to keep the microphone open.
- `any language`: listens for every language, not only your usual one.
- `effort`: `low`, `medium` or `high`. The least Friday thinks about it; `low` keeps it quick whatever is asked.
- `icon`: one of the names in `apps/renderer/src/ui/icons.tsx`.
