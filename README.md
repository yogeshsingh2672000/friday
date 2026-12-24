# Project Friday

> A realtime, browser-based personal assistant that looks things up, remembers, reminds and drafts, but never acts on your behalf and never reads anything personal without your click.

Friday is a small, opinionated platform for building a voice-first assistant on top of **AWS Bedrock Claude** + **Deepgram** + your browser's microphone and speakers. Open `http://localhost:5174`, press **Space**, talk. The orb reacts; Friday listens, thinks, runs tools, and replies.

---

## Table of contents

1. [What you get](#what-you-get)
2. [Architecture](#architecture)
3. [Quick start](#quick-start)
4. [API keys & costs](#api-keys--costs)
5. [How a turn flows](#how-a-turn-flows)
6. [Repository layout](#repository-layout)
7. [Configuration reference](#configuration-reference)
8. [State machine](#state-machine)
9. [Multi-agent system](#multi-agent-system)
10. [Tools the LLM can call](#tools-the-llm-can-call)
11. [Memory system](#memory-system)
12. [Cancellation & interruption](#cancellation--interruption)
13. [TTS modes](#tts-modes)
14. [Wake word (optional)](#wake-word-optional)
15. [Development workflow](#development-workflow)
16. [Building for production](#building-for-production)
17. [Troubleshooting](#troubleshooting)
18. [Tech stack](#tech-stack)
19. [License](#license)

---

## What you get

- **Voice in, voice out** — Sarvam for listening and speaking over streaming WebSockets, or Deepgram for STT with the OS's built-in `speechSynthesis` (optionally ElevenLabs) for TTS.
- **Multi-agent orchestration** — a fast Haiku-style router classifies each request and dispatches to one of five agent specialisations (orchestrator / intelligence / memory / voice / ui), each with its own system prompt, temperature and tool subset. All backed by the same Bedrock-hosted Claude.
- **Native tool use** — Claude can call local functions (system info, math, HTTP fetch, UI cards, memory read/write) via the Anthropic SDK's tool API.
- **Persistent memory** — facts worth keeping are saved on this computer and found again by meaning, once you allow it.
- **Real interruption** — start speaking while Friday is talking and the LLM stream, the speech synth and the audio playback all stop within milliseconds.
- **Thought bubble**: while Friday works, a small bubble beside the hologram shows the current step and its time, then fades. Click it for every step with its input and result.
- **Canvas**: tables, charts, maps, timelines, diagrams, drawings and money sliders appear in the middle while Friday talks. Say "remove the second one" to change it. The last few stay in Display.
- **3D map**: Friday flies you from place to place over real buildings and hills, with real walking and driving routes. Ask for a tour and it tells you about each stop. Click a stop for a photo and a short text, or a day in the plan to go there.
- **Questions with options**: when a choice changes the result, Friday asks on the canvas and you click, type or say the answer.
- **Effort that fits the question**: quick questions are answered at once; hard ones get more thinking time.
- **Skills**: cooking, lessons, an interpreter, travel, shopping, government services, fact checks, decisions, role play, focus, games and more. Each is one text file in [`skills/`](skills/README.md), so you can add your own.
- **Talk over Friday**: after a spoken question the microphone stays open, on this computer only, so you can interrupt by speaking. With "Keep listening" it stays open for a whole session.
- **On your phone**: turn it on with the phone button, scan the code, and use Friday from the same Wi-Fi.
- **"?"** lists what Friday can do, with examples to click.
- **An interactive hologram**: drag it to spin, click it to talk or stop. It moves with your microphone and with each word Friday speaks, changes colour by state (blue listening, amber thinking and speaking, red on error), and shows running tools. Drawn on a 2D canvas that lowers its own detail if frames run long. The original Three.js scene is still in the repo.
- **Few requirements** — an LLM provider and a Sarvam or Deepgram key. Everything else is optional.

---

## Your data and permissions

Friday asks on screen before it reads anything personal: memory, email, calendar, files, code, screen or meeting notes. Each is asked for separately.

- **Only a click counts.** Nothing said, typed or decided by the model can give a permission. No answer within 60 seconds is a no.
- **A yes ends 24 hours after the click**, however often it is used. The check compares two timestamps in code ([`permission-gate.ts`](packages/tools/src/permission-gate.ts)); it takes no noticeable time.
- **It ends completely.** Cached files are dropped, and earlier answers made from that data are hidden from the model.
- **The shield icon** shows what is allowed and for how long, with a button to lock it now.
- **Read-only.** A tool that would send, buy, change or delete something outside Friday cannot be registered.
- **Web requests are checked.** After reading personal data, Friday shows you the exact text before it goes into a web search or address.

**The phone link** is off until you turn it on at the computer. A phone needs the 8-digit code from the screen (valid 5 minutes, one phone, 8 tries), is remembered for 30 days, and can be forgotten at any time. The connection is encrypted with a certificate this computer made itself, which is why the phone shows a warning. A phone can never give a permission.

**Maps** use free public services: OpenFreeMap (map), EOX (satellite), Amazon open data (hills), photon.komoot.io and Wikipedia (places and photos), routing.openstreetmap.de (routes). They receive the place names and the area you look at, never your own location. The satellite pictures are for non-commercial use only (CC BY-NC-SA 4.0).

What Friday reads is sent to the LLM provider you chose, because that is what answers you. Your own reminders, watched pages and practice scores are Friday's notes and need no permission. They are stored unencrypted in `.data/`, with memory and meeting notes, and are ignored by git.

## What it can do

| Ability | Needs |
|---|---|
| Memory on this computer | Nothing. Downloads a language model (about 130 MB) once |
| Web search, research with sources, news, weather | Nothing. `TAVILY_API_KEY` makes search faster; `FRIDAY_CITY` for your weather |
| Hands-free: say "Friday, …", then keep talking | The ear button. Downloads a speech model (about 40 MB) once. The name is recognised on your computer |
| Reminders, timers, watched pages, daily briefing | Friday open in a browser tab |
| Files (PDF, Word, PowerPoint, text) | `FRIDAY_FOLDERS` |
| Code projects | `FRIDAY_PROJECTS` |
| Calendar | `CALENDAR_ICS_URLS` |
| Email | `EMAIL_IMAP_HOST`, `EMAIL_USER`, `EMAIL_PASSWORD` |
| Look at your screen | You pick the window each time |
| Meeting notes | The people button. The sound goes to your speech provider |
| Drafts to copy, quizzes, interview practice, courses | Nothing |
| Canvas, small programs in a sealed box, loans, tax and savings, background sounds | Nothing |
| Word, PowerPoint, Excel, PDF and CSV files to download | Nothing |
| Share, gold and crypto prices, currency, air quality, cricket scores | Nothing. These are free public services and can stop working |
| Create pictures | `OPENAI_API_KEY` with credit |
| Friday on your phone | The phone button. Same Wi-Fi |
| Hindi and Hinglish | `SARVAM_LANGUAGE=auto` to speak it |

---

## Architecture

Two processes talk over one WebSocket.

```
            ┌───────────────────────────────────────────┐
            │  Browser  (http://localhost:5174)         │
            │  • Mic capture (AudioWorklet → 16k PCM)   │
            │  • Wake word (Porcupine — optional)       │
            │  • Browser TTS (speechSynthesis API)      │
            │  • Reactive UI + state store (zustand)    │
            └────────────────┬──────────────────────────┘
                             │ WebSocket  (typed events)
            ┌────────────────▼──────────────────────────┐
            │  Orchestrator  (Node, ws://127.0.0.1:8787)│
            │  • Pipeline + state machine + interrupt   │
            │  • Deepgram streaming STT (server-side WS)│
            │  • Claude (Bedrock) streaming + tools     │
            │  • Agent router (fast Haiku-style call)   │
            │  • Memory: pgvector + Cohere embeddings   │
            │  • ElevenLabs streaming TTS (optional)    │
            └───────────────────────────────────────────┘
```

The browser holds **no API keys**. All third-party credentials live in the orchestrator's environment. The orchestrator never speaks directly to the user's mic or speakers — it only sees JSON event frames over WebSocket.

---

## Quick start

**Prerequisites**

- Node ≥ 20.11
- pnpm ≥ 9
- A modern Chromium/Firefox/Safari browser
- A microphone

**Steps**

```powershell
# 1. Install
pnpm install

# 2. Copy env templates and fill in keys
Copy-Item .env.example .env
Copy-Item apps/renderer/.env.example apps/renderer/.env
# Edit both files — see "API keys & costs" below for which ones are required.

# 3. Run everything
pnpm dev
```

`pnpm dev` starts:
- **Vite** dev server at <http://localhost:5174>
- **Orchestrator** on `ws://127.0.0.1:8787`

Open <http://localhost:5174>, grant microphone permission, and press **Space** (or click **Talk** or the hologram). To type instead, press **/**. **Esc** stops Friday and **Ctrl+K** opens every command.

---

## Choosing the LLM

`pnpm dev` asks which LLM to use. Skip the question with `pnpm dev --llm=<id>`.

| Id | Uses | Needs |
|---|---|---|
| `claude-subscription` | Your own Claude Code login, through `claude -p` | [Claude Code](https://code.claude.com) installed and signed in |
| `anthropic` | Anthropic API | `ANTHROPIC_API_KEY` |
| `openai` | OpenAI API | `OPENAI_API_KEY` |
| `bedrock` | Claude on AWS Bedrock | AWS keys |

With `claude-subscription`, usage counts towards your plan's limits, and chats are not saved to your Claude Code history. It is meant for personal use on your own machine; anyone else running Friday needs their own login or an API key.

Every option needs a Sarvam or a Deepgram key for speech. Memory is kept in a file on this computer. To use Postgres and AWS embeddings instead, set `FRIDAY_MEMORY=postgres` and run `pnpm db:up` and `pnpm migrate`.

---

## API keys & costs

| Service | Required? | What it costs | Env var(s) |
|---|---|---|---|
| **AWS Bedrock** (Claude + Cohere embeddings) | Only for `bedrock` or `FRIDAY_MEMORY=postgres` | Pay-per-token. Sonnet 3: ~$3 / $15 per 1M input/output tokens. Cohere embeddings ~$0.10 / 1M tokens. | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION` |
| **Sarvam** (streaming STT + TTS) | This or Deepgram | ₹0.49 per minute heard, ₹2 per 1,000 characters spoken, plus GST. ₹100 free credit on signup. | `SARVAM_API_KEY` |
| **Deepgram** (streaming STT) | This or Sarvam | $200 free credit on signup, then ~$0.0043/min of audio for Nova 2. | `DEEPGRAM_API_KEY` |
| **ElevenLabs** (premium TTS) | Optional | Free tier = 10k chars/month. Premium plans from $5/month. | `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID` |
| **Picovoice Porcupine** (wake word) | Optional | Free for personal use. | `VITE_PICOVOICE_ACCESS_KEY` (renderer env) |

> **Bedrock model access**: before first use, open the AWS Bedrock console → **Model access** in your chosen `AWS_REGION` and request access to `anthropic.claude-3-sonnet-20240229-v1:0` and `cohere.embed-multilingual-v3`. Approval is usually instant.

**Want it fully free?**
- Skip Sarvam's voice and ElevenLabs → set `FRIDAY_DISABLE_TTS=true`. The OS's `speechSynthesis` does TTS locally.
- Skip Picovoice → leave the access key empty. Press **Space** or click **Talk** instead of saying "Jarvis".
- The LLM provider and the speech service are the only true costs.

---

## How a turn flows

```
   user                renderer                orchestrator              external
    │                     │                         │                       │
    │ press Space ───────►│ client.wake             │                       │
    │                     │────────────────────────►│ beginTurn()           │
    │                     │                         │ open Deepgram WS ────►│ STT
    │                     │ client.audio.frame ────►│ forward frames ──────►│
    │ "what time is it?"  │  (16k PCM, 20ms)        │                       │
    │                     │                         │◄──── transcript ──────│
    │                     │  utterance_end ◄────────│                       │
    │                     │                         │ AgentRouter.route()   │
    │                     │                         │ → orchestrator agent  │
    │                     │                         │ memory.search()       │
    │                     │                         │ messages.stream() ───►│ Bedrock
    │                     │◄── assistant.delta ─────│◄── tool_use blocks ───│
    │ "it's 4:13 PM"      │ browserTts.feed()       │ tool.run() (parallel) │
    │  (spoken)           │                         │◄── continued stream ──│
    │                     │◄── assistant.message ───│                       │
    │                     │                         │ summariser.compact()  │
    │                     │◄── server.phase: idle ──│                       │
```

1. **Wake** — Renderer detects the wake word OR receives a manual trigger. Sends `client.wake` over WS.
2. **Listen** — Orchestrator opens a Deepgram WebSocket. State: `idle → listening → transcribing`.
3. **Capture** — Renderer streams 16 kHz mono PCM frames (20 ms each, base64). Orchestrator pipes them straight to Deepgram.
4. **Endpoint** — Deepgram fires `utterance_end` when the user pauses. Orchestrator closes STT; state → `thinking`.
5. **Route** — A short Claude call (`AgentRouter`) with forced tool use picks the best specialist.
6. **Retrieve** — Orchestrator embeds the user text and finds the top-K most relevant long-term memories from pgvector. These get injected into the agent's system prompt.
7. **Stream** — Agent's `messages.stream()` runs through `ClaudeClient.run()`. Each text delta is fanned out: to the renderer (for transcript + browser TTS) and, if enabled, to ElevenLabs. Tool-use blocks are dispatched to local handlers, results appended back into the conversation, and the loop continues until `end_turn`.
8. **Speak** — Browser's `speechSynthesis` speaks each completed sentence as it arrives (or the renderer plays ElevenLabs PCM frames in server mode).
9. **Interrupt** — If the user starts speaking again, an energy-based VAD on the mic stream fires `client.interrupt`. The orchestrator's `InterruptionManager` cancels the Claude stream, kills the TTS socket, ramps playback gain to zero, and snaps back to `idle`.
10. **Persist** — A background `ConversationSummariser` compacts older turns into 1–3 declarative facts and writes them to the vector store. Older raw history is dropped from the in-memory buffer so context stays bounded.

---

## Repository layout

```
friday/
├── apps/
│   ├── orchestrator/        Node process — owns API keys, runs the pipeline
│   │   └── src/
│   │       ├── index.ts             entry, wires everything together
│   │       ├── state-machine.ts     allowed-transition table per turn phase
│   │       ├── interruption.ts      cancellation tokens, one per turn
│   │       ├── pipeline.ts          turn lifecycle (STT → LLM → TTS)
│   │       ├── ws-server.ts         WebSocket server, message routing
│   │       └── lifecycle.ts         graceful shutdown
│   └── renderer/            Vite + React frontend (the browser app)
│       └── src/
│           ├── App.tsx               root component
│           ├── lib/
│           │   ├── controller.ts     glues WS, audio bridge, browser TTS
│           │   ├── ws-client.ts      reconnecting WebSocket client
│           │   ├── audio-bridge.ts   mic + wake word + playback
│           │   ├── browser-tts.ts    speechSynthesis wrapper
│           │   └── state-store.ts    zustand UI state
│           ├── scene/                Visual presence
│           │   ├── Hologram.tsx + hologram-engine.ts   Canvas 2D hologram (default)
│           │   └── Scene.tsx + Core/Particles/Rings/Stars
│           │                            Three.js cinematic version
│           │                            (swap in App.tsx to enable)
│           └── ui/                   HUD components
│
├── packages/
│   ├── shared/              Types, event bus, cancellation, logger, config
│   ├── audio/               Browser (wake/mic/playback) + node-safe PCM/VAD
│   ├── stt/                 Deepgram streaming client
│   ├── llm/                 Bedrock-Claude client + tool registry + router
│   ├── tts/                 ElevenLabs streaming WebSocket client
│   ├── memory/              Postgres + pgvector + Bedrock-Cohere embeddings
│   └── tools/               Concrete tool implementations
│
├── scripts/
│   ├── setup.ps1            One-shot Windows setup
│   ├── setup.sh             POSIX equivalent
│   └── dev-all.ps1          Convenience launcher
│
├── docker-compose.yml       Postgres 16 with pgvector preinstalled
├── pnpm-workspace.yaml
├── turbo.json
├── tsconfig.base.json
├── .env.example             Server-side keys (Bedrock, Deepgram, etc.)
└── apps/renderer/.env.example    Browser-side config (WS URL, TTS mode)
```

---

## Configuration reference

All server-side env vars live in `.env` (repo root). Browser-exposed vars live in `apps/renderer/.env` and are prefixed `VITE_`.

### Server (`.env`)

| Variable | Default | Purpose |
|---|---|---|
| `AWS_ACCESS_KEY_ID` | _required_ | Bedrock auth (Claude + Cohere). |
| `AWS_SECRET_ACCESS_KEY` | _required_ | |
| `AWS_REGION` | `us-east-1` | Bedrock region. Must match the region where you enabled model access. |
| `AWS_SESSION_TOKEN` | _optional_ | For temporary STS credentials. |
| `BEDROCK_MODEL_ID` | `anthropic.claude-3-sonnet-20240229-v1:0` | Claude model used by every agent. |
| `BEDROCK_EMBEDDING_MODEL_ID` | `cohere.embed-multilingual-v3` | 1024-dim embeddings for memory. |
| `FRIDAY_MAX_TOKENS` | `4096` | Per-turn output cap. |
| `SARVAM_API_KEY` | _optional_ | When set, Sarvam does the listening and the speaking. |
| `SARVAM_LANGUAGE` | `en-IN` | Language you speak: `en-IN`, `hi-IN`, ... or `auto` to detect it. |
| `SARVAM_VOICE` | `aparna_en_companion` | [Voice list](https://docs.sarvam.ai/api/api-guides-tutorials/text-to-speech/voices). |
| `SARVAM_STT_MODEL` | `saaras:v4` | |
| `SARVAM_TTS_MODEL` | `bulbul:v4-flash` | |
| `DEEPGRAM_API_KEY` | _required without Sarvam_ | Streaming STT. |
| `DEEPGRAM_MODEL` | `nova-2` | |
| `DEEPGRAM_LANGUAGE` | `en-US` | |
| `ELEVENLABS_API_KEY` | _optional_ | Set to enable server-rendered TTS. Leave blank for text-only / browser TTS. |
| `ELEVENLABS_VOICE_ID` | `21m00Tcm4TlvDq8ikWAM` | Default "Rachel" voice. |
| `ELEVENLABS_MODEL` | `eleven_turbo_v2_5` | |
| `FRIDAY_DISABLE_TTS` | `false` | `true` keeps the browser's voice even if Sarvam or ElevenLabs has a key. |
| `DATABASE_URL` | `postgres://postgres:1212@localhost:5432/friday` | Memory store. |
| `PGVECTOR_DIM` | `1024` | Must match the embedding model's dimension. |
| `ORCHESTRATOR_HOST` | `127.0.0.1` | WS bind address. |
| `ORCHESTRATOR_PORT` | `8787` | |
| `LOG_LEVEL` | `info` | `fatal`/`error`/`warn`/`info`/`debug`/`trace`. |

### Renderer (`apps/renderer/.env`)

| Variable | Default | Purpose |
|---|---|---|
| `VITE_ORCHESTRATOR_URL` | `ws://127.0.0.1:8787` | WebSocket URL the renderer connects to. Set to `wss://...` for production. |
| `VITE_TTS_MODE` | _empty_ | Empty = use the server's voice when it has one. `browser` = always the free `speechSynthesis`. |
| `VITE_TTS_VOICE` | _optional_ | Specific OS voice URI. Discover via DevTools: `speechSynthesis.getVoices()`. |
| `VITE_PICOVOICE_ACCESS_KEY` | _optional_ | Enables hands-free wake word. Empty = manual triggers only. |
| `VITE_PORCUPINE_KEYWORD` | `jarvis` | Any of Picovoice's built-ins: `jarvis`, `computer`, `alexa`, `hey google`, etc. |

---

## State machine

```
                       ┌─────────────────┐
       ┌──────────────►│      idle       │◄──────────────┐
       │               └─────────┬───────┘               │
       │                         │ wake / text           │
       │                         ▼                       │
       │               ┌─────────────────┐               │
       │               │   listening     │               │
       │               └─────────┬───────┘               │
       │                         │ stt open              │
       │                         ▼                       │
       │               ┌─────────────────┐               │
       │               │ transcribing    │               │
       │               └─────────┬───────┘               │
       │                         │ endpoint              │
       │                         ▼                       │
       │               ┌─────────────────┐               │
       │               │    thinking     │◄────┐         │
       │               └─────┬───────┬───┘     │         │
       │                     │       │ tool_use         │
       │                     │       ▼         │         │
       │                     │ ┌─────────────┐ │         │
       │                     │ │tool_calling │─┘         │
       │                     │ └─────────────┘           │
       │                     ▼ first text_delta          │
       │               ┌─────────────────┐               │
       │               │    speaking     ├──── end_turn ─┘
       │               └─────────┬───────┘
       │  user barge-in /        │
       │  manual stop  ──────────┴──────────┐
       │                                    │
       │               ┌─────────────────┐  │
       └───────────────┤  interrupted    │◄─┘
                       └─────────────────┘
```

The allowed-transition table lives in `apps/orchestrator/src/state-machine.ts`. Illegal transitions throw — caught defensively in a few places where the timing can race (e.g. rapid wake-word retriggers).

---

## Multi-agent system

Friday isn't "five different models" — it's one Bedrock-hosted Claude wearing different hats. The `AgentRouter` makes a quick tool-forced call to a Claude model with the schema:

```json
{ "agent": "orchestrator | intelligence | memory | voice | ui",
  "reason": "...",
  "confidence": 0.0 - 1.0 }
```

Then the chosen agent receives a tailored **system prompt** + **tool subset** + **temperature/max_tokens** override:

| Agent | When it's picked | Tools available |
|---|---|---|
| `orchestrator` | Default. General conversation, light Q&A, casual commands. | `memory_*`, `compute`, `get_current_time`, `system_info`, `http_get`, `ui_*` |
| `intelligence` | Multi-step reasoning, code questions, planning, research. Lower temperature, bigger token budget. | `http_get`, `compute`, `memory_*` |
| `memory` | Explicit "remember this" / "what did I tell you about X" / "forget X". | `memory_*` |
| `voice` | Reserved for rewriting text for spoken delivery (rarely picked by the router). | none |
| `ui` | Explicit dashboard / display / chart requests. | `ui_*` |

All agent specs live in [`packages/llm/src/agents.ts`](packages/llm/src/agents.ts). Adding a new agent is ~15 lines.

---

## Tools the LLM can call

| Tool | Purpose |
|---|---|
| `get_current_time` | Local time (optionally in a given IANA timezone). |
| `compute` | Arithmetic with `Math.*` functions. Parsed, never run as code. |
| `system_info` | CPU count, total/free memory, uptime, OS. |
| `http_get` | Read-only HTTP fetch with body cap, abort signal, no mutation. |
| `memory_remember` | Store a fact in the vector store. |
| `memory_recall` | Semantic search over stored facts. |
| `memory_forget` | Delete a memory by id. |
| `memory_list_recent` | List the N most recent memories for the current session. |
| `ui_show_card` | Render a card on the renderer (info / warn / success / error tones). |
| `ui_show_list` | Render a bullet list. |
| `ui_show_image` | Render an image at a URL. |
| `ui_set_scene` | Switch the orb mood (calm / alert / focused / celebrate). |
| `ui_clear` | Dismiss cards. |

Tools are defined in [`packages/tools/src/`](packages/tools/src). Each tool declares a Zod schema for its input — that schema is auto-converted to JSON Schema and shipped to Claude's tool-use API. Adding a new tool is a single `defineTool({ ... })` block.

---

## Memory system

Two layers:

**Short-term (in-process)**
- The orchestrator keeps a rolling array of `AgentMessage` turns.
- Once it exceeds `bufferTurns * 1.5` (~18 turns by default), the `ConversationSummariser` takes the oldest half, asks Claude to extract 1–3 declarative facts, writes them to the vector store, and drops them from the buffer.

**Long-term (Postgres + pgvector)**
- Cohere Multilingual v3 produces 1024-dim embeddings via Bedrock.
- Cosine distance over an IVFFlat index (`lists=100`) for sub-millisecond retrieval at millions of rows.
- Each retrieval surfaces up to 5 facts that get inserted into the agent's system prompt as a "Relevant memories" block.

Schema is in [`packages/memory/src/migrate.ts`](packages/memory/src/migrate.ts). Migrations are idempotent and auto-create the database if it's missing.

---

## Cancellation & interruption

Every long-running per-turn operation receives a `CancellationToken` from the `InterruptionManager` (one armed turn at a time):

- Claude SDK calls → token's `AbortSignal`
- Deepgram WebSocket → `requestClose()` on cancel
- ElevenLabs WebSocket → hard close on cancel
- Tool executors → `ToolContext.signal`
- Browser audio playback → gain ramps to 0 over 8ms
- Browser TTS → `speechSynthesis.cancel()`

Calling `pipeline.interrupt(reason)` returns synchronously (from the caller's POV) once every component has been notified. Subsequent interrupt calls are no-ops on the same armed turn.

Tested in [`apps/orchestrator/src/interruption.test.ts`](apps/orchestrator/src/interruption.test.ts).

---

## TTS modes

Friday uses the server's voice when a key for one is set, and the browser's voice otherwise. If the server's voice fails, the browser speaks that reply instead.

**Sarvam (needs `SARVAM_API_KEY`)**
- The connection opens while you are still talking, so it adds no delay to the reply.
- Each finished sentence is sent as Claude writes it, and the audio plays as it arrives.
- `pnpm check:voice` tests the key and prints the delays on your connection.

**Browser (free)**
- Uses `window.speechSynthesis` directly in the browser.
- Sentence-aware buffering: as soon as Claude emits a complete sentence (`.`, `!`, `?`, `:`, `\n`), it's queued to the synthesizer. Playback starts within ~50 ms of the first sentence.
- Voice quality depends on the OS. Windows 11 has "Natural" voices (Aria, Eric, Jenny) — install them via *Settings → Time & language → Speech*. macOS and Linux have decent built-ins.
- Set `VITE_TTS_VOICE` to a `voiceURI` from `speechSynthesis.getVoices()` to pick a specific one.

**ElevenLabs (paid)**
- Orchestrator opens a streaming WebSocket to ElevenLabs.
- PCM (24 kHz, mono, Int16) frames stream back; renderer plays them gaplessly via Web Audio scheduling.
- Sub-300 ms first-byte latency with the `eleven_turbo_v2_5` model.
- Requires `ELEVENLABS_API_KEY` and `ELEVENLABS_VOICE_ID`.

Set `FRIDAY_DISABLE_TTS=true` or `VITE_TTS_MODE=browser` to always use the browser's voice.

---

## Wake word (optional)

The default flow is **manual trigger**: press `Space` or click **Talk**. Hands-free wake word requires a free [Picovoice](https://console.picovoice.ai) access key.

When the key is set:
- The renderer loads Porcupine (WASM, ~1.7 MB) and the chosen keyword model in a Web Worker.
- Mic frames are tapped via `WebVoiceProcessor` (separate from the main capture path) and scanned continuously.
- On detection, the renderer sends `client.wake` to the orchestrator and starts forwarding mic audio for STT.

Supported keywords: `jarvis`, `computer`, `alexa`, `hey google`, `ok google`, `picovoice`, `porcupine`, `bumblebee`, `terminator`, and several more. Set via `VITE_PORCUPINE_KEYWORD`.

To disable wake word entirely, leave `VITE_PICOVOICE_ACCESS_KEY` empty.

---

## Development workflow

```powershell
pnpm dev              # turbo --parallel: orchestrator, renderer
pnpm typecheck        # tsc --noEmit across all workspaces
pnpm test             # vitest run
pnpm build            # production builds in each workspace's dist/
pnpm clean            # remove dist + .turbo
pnpm db:up            # docker compose up -d postgres
pnpm db:down
pnpm migrate          # idempotent: db + extension + tables
```

**Adding a tool**

1. Open one of [`packages/tools/src/system-tools.ts`](packages/tools/src/system-tools.ts) (or write a new file).
2. Call `defineTool({ name, description, tags, input: zodSchema, run })`.
3. The agent whose `toolTags` includes one of your tags will see it automatically.

**Adding an agent**

1. Add an entry to `AGENTS` in [`packages/llm/src/agents.ts`](packages/llm/src/agents.ts) with `systemPrompt`, `toolTags`, and any temperature/maxTokens overrides.
2. Add the new agent id to the router's `enum` in [`packages/llm/src/router.ts`](packages/llm/src/router.ts).

**Re-enabling the cinematic Three.js scene**

In [`apps/renderer/src/App.tsx`](apps/renderer/src/App.tsx) change:
```ts
import { Hologram } from './scene/Hologram';
```
to:
```ts
import { Scene } from './scene/Scene';
```
and render `<Scene />` where `<Hologram controller={controller} />` is.
The full Three.js scene (orb with GLSL noise shader, particles, rings, bloom) lives in [`apps/renderer/src/scene/Scene.tsx`](apps/renderer/src/scene/Scene.tsx).

---

## Building for production

```powershell
pnpm build
```

- **Renderer** → `apps/renderer/dist/` is a plain static SPA. Deploy to Vercel / Netlify / S3+CloudFront / nginx / Cloudflare Pages. **At build time** set `VITE_ORCHESTRATOR_URL=wss://orchestrator.your-domain` so the bundled JS points at the right WebSocket.
- **Orchestrator** → `apps/orchestrator/dist/index.js` is a plain Node app. Run under Node ≥ 20 with all `.env` values set in the process environment. Front it with a TLS-terminating reverse proxy (Caddy, nginx, Fly.io's edge) so the renderer can connect via `wss://`.

**Never** put `AWS_*`, `DEEPGRAM_API_KEY`, or `ELEVENLABS_API_KEY` into the renderer environment. Those belong to the orchestrator only.

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `Reconnecting…` never goes away | Orchestrator isn't listening, or wrong `VITE_ORCHESTRATOR_URL`. | Check the orchestrator's terminal for `ws server listening`. Open DevTools → Console; the WS client logs `[ws] connecting to ...`. |
| Friday uses the browser's voice although Sarvam has a key | `FRIDAY_DISABLE_TTS=true`, or Sarvam refused the key or ran out of credit. | Read the `voice:` and `speech failed` lines in the terminal, then run `pnpm check:voice`. |
| `payment_required` in TTS logs | ElevenLabs quota exhausted. | Set `FRIDAY_DISABLE_TTS=true` or switch to `VITE_TTS_MODE=browser`. |
| `password authentication failed for user "friday"` on migrate | Default `DATABASE_URL` doesn't match your Postgres. | Edit `DATABASE_URL` in `.env` to match (e.g. `postgres://postgres:yourpass@localhost:5432/friday`). |
| `database "friday" does not exist` | First-run migration not done. | `pnpm migrate` (it auto-creates the DB). |
| `vector type not found in the database` (one-time warning) | Migration hadn't run yet at startup; the warning is benign and disappears next startup. | Just run `pnpm migrate` once. |
| `Cannot read properties of undefined (reading 'method')` from Bedrock | `@anthropic-ai/sdk` / `bedrock-sdk` version mismatch. | Make sure `pnpm-lock.yaml` matches the committed versions; run `pnpm install`. |
| `Illegal transition: idle -> transcribing` | Pre-fix bug from rapid wake-button mashing. | Already handled — pipeline aborts the late STT-open. If you still see it, share the full log. |
| Wake word not firing | Missing `apps/renderer/public/porcupine_params.pv` OR empty `VITE_PICOVOICE_ACCESS_KEY`. | Run the setup script, or click `WAKE` instead. |
| Mic permission silently denied | Browser remembered a "no" from a previous session. | Click the lock icon in the address bar, set Microphone → Allow, reload. |
| Voice quality is robotic | OS doesn't have neural voices installed. | Windows 11: *Settings → Time & language → Speech → Manage voices* → add "Microsoft Aria (Natural)". |

---

## Tech stack

| Layer | Tech |
|---|---|
| Monorepo | pnpm workspaces + Turborepo |
| Language | TypeScript (strict, ES2022) |
| Server | Node 20+, `ws`, `pino`, `zod` |
| Browser | React 18, Vite, zustand |
| LLM | AWS Bedrock — `anthropic.claude-3-sonnet-20240229-v1:0` via `@anthropic-ai/bedrock-sdk` |
| Embeddings | AWS Bedrock — `cohere.embed-multilingual-v3` |
| STT | Sarvam Saaras v4 or Deepgram Nova 2 (streaming WS) |
| TTS | Sarvam Bulbul v4 Flash or ElevenLabs (streaming WS), or `speechSynthesis` |
| Wake word | Picovoice Porcupine (WASM, optional) |
| Memory | PostgreSQL 16 + `pgvector` |
| Audio I/O | Web Audio API + AudioWorklet (browser-side) |
| 3D (optional) | Three.js + react-three-fiber + custom GLSL shaders |

---

## License

MIT. See [LICENSE](LICENSE) for details. Copy and adapt freely.
