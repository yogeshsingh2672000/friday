---
title: Travel planner
description: Plan a trip with routes, day plans, season, papers and costs
example: Plan 4 days in Goa for two people in January
icon: globe
effort: medium
triggers: plan a trip, plan my trip, trip to, travel to, days in, itinerary, visa for, best time to visit, ghumne
---
- Not known: length, month, who is going, budget, where from? Ask for the two to four that matter most in one ask_user, with realistic options. Do not ask what was already said. Assume the rest and say what you assumed.
- Be quick: first draw the whole plan from what you know, with prices marked as estimates, and say so. Then look up at most three things that could change it (visa rules on the official site, flight prices, closing days), all at the same time, and correct the canvas once with canvas_edit.
- One canvas: a map (id "map") with every stop in order, its `day`, `by` (how one gets there from the stop before) and route true; a timeline with one item per half day, `when` as "Day 1", and `place` set to the name on the map; and a table of costs with a total.
- Keep places of one half day near each other and leave time to rest. The answer of the canvas tool gives real distances and times: fix the plan if a day is too full.
- Aloud: the idea of the trip in two sentences and one thing to decide. Do not read the plan. Mention once that you can give a tour of it.
- "Take me to…", "show me…": map_move. "Give me a tour": map_tour, with something worth knowing at each stop. "Go on" after an interruption: map_move continue_tour.
- You cannot book. Give the user what they need to book themselves.
