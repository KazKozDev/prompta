# CLI

```bash
npm run pipeline -- "your rough request" --provider ollama --model deepseek-v4.1-flash:cloud
```

## Flags

| Flag | Default | What it does |
|---|---|---|
| `--help`, `-h` | off | Print usage and exit; no request, provider or model needed |
| `--provider` | required | Model provider: `gemini`, `openai`, `ollama`, `anthropic`, `xai` |
| `--model` | required | Generator model name |
| `--budget N` | from brief | Max model calls a technique may use (positive integer) |
| `--deterministic` | off | Fill the template without a synthesis call |
| `--execution-profile` | `universal` | Target environment: `universal`, `web`, `local`, `agent` |
| `--agent-capabilities` | none | Comma list with `agent`: `web,files,code,integrations` |
| `--json` | off | Print the full result object as JSON |

Place `--` before request text that starts with a double dash, so it is not read as a flag.

The CLI has no target flag; named provider and model targets are available in the desktop app and MCP server.

## Environment variables

Keys are read from the environment or `.env.local` in the repo root. The MCP server's own variables are in the [MCP guide](../../apps/mcp/README.md#model-configuration).

| Variable | Required | Default | What it does |
|---|---|---|---|
| `GEMINI_API_KEY` | When `--provider gemini` | — | Google Gemini API key |
| `OPENAI_API_KEY` | When `--provider openai` | — | OpenAI API key |
| `ANTHROPIC_API_KEY` | When `--provider anthropic` | — | Anthropic API key |
| `XAI_API_KEY` | When `--provider xai` | — | xAI API key |
| `OLLAMA_HOST` | No | local daemon | Custom Ollama server URL |
| `OLLAMA_API_KEY` | For direct ollama.com API | — | Ollama cloud API key |
