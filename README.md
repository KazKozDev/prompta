# Prompta — Prompt generator for Claude, GPT & open-weight models

Turn a rough, stream-of-thoughts request into a structured prompt—or a `SKILL.md`—and compare it against a zero-shot baseline.

By default, Prompta picks a technique from a catalog of 90 and explains the choice. If you choose the model the prompt is for, it follows that model's official guide instead and lists the rules it used, with links. It has saved guides for Claude, ChatGPT, Gemini, Grok, Hermes and 20 open-weight models.

![Prompta turns a question about cancellations into a prompt that groups reviews, counts reasons and suggests fixes](docs/assets/demo.gif)

macOS app · CLI · MCP server · MIT

## Download for Mac

**[Download Prompta.dmg](https://github.com/KazKozDev/prompta/releases/latest/download/Prompta.dmg)** (about 150 MB, Apple Silicon, macOS 13 or newer)

Open it and drag Prompta into Applications. The app is not notarized by Apple, so macOS blocks the first launch: open **System Settings → Privacy & Security** and click **Open Anyway**.

Then pick a provider and model in **Settings**: use an API key or a local Ollama daemon.

### Build it yourself

You need Apple's command line tools (`xcode-select --install`) and about 2 GB of free space. The script downloads everything else, including its own Python and Node, into the project folder.

```bash
git clone https://github.com/KazKozDev/prompta.git
cd prompta
./scripts/build/make-app.sh
```

The result is `release/standalone/Prompta.app`.

## Run from source

You need Node.js 22.18+ and a model provider: an API key or a local Ollama daemon. The desktop app also needs Python 3.12.

```bash
git clone https://github.com/KazKozDev/prompta.git
cd prompta
```

### Desktop app

```bash
python3.12 -m venv .venv
source .venv/bin/activate
pip install -r apps/desktop/requirements.txt
python apps/desktop/app.py
```

Then pick a provider and model in **Settings**.

### CLI

This example uses a local Ollama daemon and needs no API key. Its `:cloud` model needs a one-time sign-in; skip that line if you use a local chat model.

```bash
ollama signin
npm run pipeline -- "sort support emails into billing/shipping/returns, strict JSON" --provider ollama --model deepseek-v4.1-flash:cloud
```

It prints the generated prompt, the reason for the chosen technique and the zero-shot baseline. Other providers need an API key in an environment variable or in `.env.local`: see the [CLI guide](docs/guides/cli.md).

### MCP server

Handy when you are vibe coding and too lazy to write proper prompts. Type a rough request and add "improve this with prompta", or ask "what should I ask next? use prompta".

To connect it to Claude Code, run this from the `prompta` folder:

```bash
claude mcp add prompta -e PROMPTA_MODEL=deepseek-v4.1-flash:cloud -- node "$PWD/apps/mcp/server.ts"
```

It adds three tools: `improve_prompt`, `suggest_next_prompts` and `review_skill`. Other clients and settings are in the [MCP guide](apps/mcp/README.md).

## Build a `SKILL.md`

The desktop app's **Skill** tab turns the same kind of rough request, plus any project files you drop in, into a reusable `SKILL.md`. Prompta writes the draft from Anthropic's official skill guides, then checks it with code. See the [desktop guide](apps/desktop/README.md).

## How it works

1. Prompta turns your rough request into a short brief: the goal and output format.
2. What happens next depends on whether you choose the model the prompt is for.
   - **No model chosen:** code removes the techniques that do not suit the task or would need too many model calls. Prompta then picks from the rest, the cheapest fit first, and explains why. In the desktop app you can ask for 1 to 5 variants, each built with a different technique, and compare them. You can also choose a technique yourself.
   - **Model chosen:** the prompt is written following that model's official guide, and Prompta lists the rules it used, with links.
3. You also get a zero-shot prompt, written without any technique, to compare with.

Details are in the [architecture notes](docs/architecture/README.md).

## Limitations

- The desktop app is macOS only. The standalone build is for Apple Silicon and is not notarized.
- The CLI cannot write a prompt for a specific target model yet. The desktop app and MCP server can.
- One request runs at a time, taking tens of seconds to about a minute depending on the model.
- The official guides are saved copies and can fall behind. A weekly job reports changes in the Claude, ChatGPT, Gemini and Grok guides but does not update them. The job does not check Hermes or open-weight guides.

## Development

```bash
npm ci
npm test && npm run typecheck && python3 scripts/maintenance/validate.py
```

Want to help? See [CONTRIBUTING.md](CONTRIBUTING.md) and the [good first issues](https://github.com/KazKozDev/prompta/labels/good%20first%20issue).

---

<div align="center">

<img src="docs/assets/app-window-shimmer.png" width="100%" alt="Prompta desktop app: the request form on the left and an empty result area with the Prompta name on the right">

<br>

![macOS](https://img.shields.io/badge/macOS-333?style=flat-square&logo=apple&logoColor=fff)
![Linux](https://img.shields.io/badge/Linux-333?style=flat-square&logo=linux&logoColor=fff)
![CI](https://img.shields.io/github/actions/workflow/status/KazKozDev/prompta/ci.yml?style=flat-square&label=CI&color=333)
![Node](https://img.shields.io/badge/Node-22.18+-333?style=flat-square&logo=node.js&logoColor=fff)
![Python](https://img.shields.io/badge/Python-3.12-333?style=flat-square&logo=python&logoColor=fff)
![License](https://img.shields.io/badge/License-MIT-333?style=flat-square)
![Version](https://img.shields.io/badge/Version-0.1.2-333?style=flat-square)

[Issues](https://github.com/KazKozDev/prompta/issues) · [LICENSE](LICENSE) · [Desktop guide](apps/desktop/README.md) · [CLI guide](docs/guides/cli.md) · [MCP guide](apps/mcp/README.md) · [LinkedIn](https://www.linkedin.com/in/kazkozdev/)

</div>
