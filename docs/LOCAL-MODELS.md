# Local models on Windows

PonyWhisper supports a local Whisper service for transcription and Ollama for
explanations. No provider API keys are needed. Audio and transcript context go
to loopback services on the same computer, with no automatic cloud fallback.
Installing dependencies and downloading model weights requires internet once;
inference can then run offline. Existing cloud providers remain selectable.

## Recommended starting configuration

For a Ryzen 9 7940HX, 32 GB RAM and RTX 4060 Laptop with 8 GB VRAM:

- STT: multilingual Whisper `small`, faster-whisper CPU `int8`, eight threads.
  This leaves the GPU available for explanations and avoids requiring CUDA DLLs
  for the first iteration. It is a starting point, not a measured live-audio
  performance guarantee.
- QA: Ollama `qwen3.5:4b-q4_K_M`, with thinking disabled, a 4,096-token context
  and the application's configured output-token limit. The model weights are
  about 3.3 GB. Prefer this over a larger model when sharing 8 GB VRAM with STT.

Whisper `small` is multilingual; do not use an English-only `.en` model for
Russian conversations. Quality and latency must be checked with both audio
sources running on the target machine before choosing a larger model.

## Setup

For an already prepared Windows checkout, start everything from one terminal:

```powershell
npm run dev:local
```

The launcher checks Ollama on port 11434 and Whisper on port 8178, reuses
running services, starts missing services in hidden background processes, and
waits for the local models before running the Electron development command.
It uses the `small` and `qwen3.5:4b-q4_K_M` presets documented below. Whisper
starts with `--offline`; the launcher never installs packages or downloads
weights. Complete the setup below once before using it.

Services remain running when the app or launcher closes, including after a
startup error. Existing services are never terminated or restarted. A different
Whisper model, missing Ollama model, or conflicting port produces an error.
Background-service logs are in `.local-models/launcher/`. A per-checkout mutex
prevents concurrent launchers from creating duplicate processes; the mutex is
released when the launcher exits. An independently started `npm run dev` is
outside this guard.

To check/start only the services without opening Electron:

```powershell
npm run dev:local -- -ServicesOnly
```

Install Python 3.11 and Ollama if missing. From the repository directory:

```powershell
npm run local:whisper:setup
ollama pull qwen3.5:4b-q4_K_M
```

Skip `ollama pull` if `ollama list` already shows that exact tag. The setup
script creates `.venv-whisper` inside the repository and does not change the
system Python environment. Models and the Python environment are Git-ignored.

In one PowerShell terminal, start Whisper:

```powershell
npm run local:whisper
```

The first start downloads Whisper weights to `.local-models/whisper`. Wait for
`Whisper ready: small, cpu/int8, http://127.0.0.1:8178`. Leave the terminal open;
Ctrl+C stops the service. After the first successful download, enforce offline
model loading with `npm run local:whisper -- --offline`.

Keep the Ollama Windows application running. If you use only its CLI and no
server is running, start `ollama serve` in another terminal. Do not start a
second instance when port 11434 is already occupied by Ollama.

In another terminal, launch PonyWhisper:

```powershell
npm run dev
```

Open **Settings → AI models** and choose **Whisper (local) → small** for STT
and **Ollama (local) → qwen3.5:4b-q4_K_M** for QA. Set the conversation language,
save, and wait for both model checks to succeed. Neither local provider belongs
in the API keys section. Starting a service does not automatically refresh an
already failed check; reopen AI model settings to check again.

## First live test

1. Select the conversation language and headphones/speakers mode.
2. Record a short phrase through the microphone, then leave a pause.
3. Play spoken audio on the default Windows output device and check the
   separate system transcript. The Windows WASAPI helper must already be built.
4. Select a transcript word and request a brief and detailed explanation.
5. Pause/stop while speaking and verify the last phrase arrives before the
   session closes. Test with both sources enabled.

Whisper currently returns finalized phrases, not word-by-word interim results.
The adapter closes a clip after 600 ms of silence or eight seconds of audio,
then adds inference time. The silence detector is a basic energy threshold;
noise and very quiet speech can affect phrase boundaries. There is no overlap
at the eight-second boundary yet. If inference cannot keep up, a bounded queue
reports an error instead of accumulating memory indefinitely. Stop drains the
remaining phrase for up to 20 seconds. Audio is held in RAM only; enabling
session history still stores final transcripts and explanations locally.
Pausing or muting a source keeps accepting its finalized text until that drain
finishes, including when history is disabled. Later stale updates are ignored.

## GPU and other models

The service supports CUDA as an optional next step:

```powershell
npm run local:whisper -- --device cuda --compute-type int8_float16
```

This requires compatible NVIDIA libraries on PATH. The faster-whisper release
used here documents CUDA 12 cuBLAS and cuDNN 9; these are not installed by our
setup script. See the [upstream requirements](https://github.com/SYSTRAN/faster-whisper#gpu).
If CUDA startup fails, use the CPU command above. GPU mode must be benchmarked
together with Ollama to verify VRAM usage and contention.

The first iteration deliberately provides one preset for each local provider.
To try another model, add a matching entry in `config/models.json` under
`whisper.stt` or `ollama.base`, preserving the adapter and local endpoint.
The entry's `apiModel` must match the service's `--model` or installed Ollama
tag exactly. Restart Electron after editing the catalogue. For Whisper, also
restart the service, e.g. `--model base`; available CLI model choices are shown
with `npm run local:whisper -- --help`. Models are never downloaded by the UI.

## Boundaries and verification

The services run separately from Electron in this iteration. Closing the app
does not stop them. Only numeric HTTP loopback endpoints are accepted by the
application; redirects to other services are rejected. Whisper binds only to
127.0.0.1 and rejects browser Origin headers. Ollama checks reject cloud-backed
model metadata and the `:cloud` tag suffix. Do not substitute cloud-backed
aliases for the documented local model.

Deterministic checks (no model downloads, GPU or microphone required):

```powershell
npm run typecheck
npm test
.\.venv-whisper\Scripts\python.exe scripts/local-whisper/test_server.py
```

Unit tests validate phrase queues, tail draining, stale-response suppression,
loopback checks, local model availability, keyless explanation routing, and
Russian/English local-service failure copy. They do not establish recognition
quality or real-time performance on physical audio devices.

Initial validation on the hardware above: the cached `small` model loaded with
`--offline` and transcribed a 4.85-second synthesized English sentence in 1.34
seconds on CPU/int8, preserving the expected text. The weights' SHA-256 matched
the official Hugging Face model metadata. This single-source synthetic check
does not validate Russian recognition or simultaneous live channels. Ollama's
installed Qwen preset also produced a Russian explanation locally (about six
seconds including initial load; about 1.2 seconds generating the answer).
