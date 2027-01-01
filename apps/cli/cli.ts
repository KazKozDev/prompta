import { resolveExecutionCapabilities } from '../../core/prompts/prompt-defaults.ts';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadCatalog } from '../../core/prompts/catalog.ts';
import { runPipeline, formatResult } from '../../core/prompts/index.ts';
import { createLLMFromEnv, PROVIDERS } from '../../core/providers/llm.ts';
import type { Provider } from '../../core/providers/llm.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');

function readEnvLocal(): Record<string, string> {
  const path = join(root, '.env.local');
  if (!existsSync(path)) return {};
  return Object.fromEntries(
    readFileSync(path, 'utf8')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && l.includes('='))
      .map((l) => {
        const i = l.indexOf('=');
        return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')];
      }),
  );
}

const usage = 'usage: node apps/cli/cli.ts "stream of thoughts" --provider gemini|openai|ollama|anthropic|xai --model <name> [--budget 3] [--deterministic] [--json] [--execution-profile universal|web|local|agent] [--agent-capabilities web,files,code,integrations] [-h|--help]';

function usageError(message: string): never {
  console.error(message);
  process.exit(2);
}

function parseArgs(argv: string[]) {
  const flags = { budget: null as number | null, deterministic: false, json: false, provider: undefined as Provider | undefined, model: undefined as string | undefined };
  let executionProfile = 'universal';
  let agentCapabilities: string[] = [];
  const words: string[] = [];
  let i = 0;
  const takeValue = () => {
    const value = argv[i];
    if (value === undefined || value.startsWith('--') || value === '-h') return undefined;
    i += 1;
    return value;
  };
  while (i < argv.length) {
    const a = argv[i++];
    if (a === '--help' || a === '-h') return { help: true } as const;
    if (a === '--') {
      words.push(...argv.slice(i));
      break;
    }
    if (a === '--budget') {
      const value = takeValue();
      const budget = Number(value);
      if (!value || !/^\d+$/.test(value) || !Number.isSafeInteger(budget) || budget < 1) {
        usageError('--budget must be a positive integer');
      }
      flags.budget = budget;
    } else if (a === '--deterministic') flags.deterministic = true;
    else if (a === '--json') flags.json = true;
    else if (a === '--provider') flags.provider = takeValue() as Provider | undefined;
    else if (a === '--model') flags.model = takeValue();
    else if (a === '--execution-profile') executionProfile = takeValue() ?? '';
    else if (a === '--agent-capabilities') agentCapabilities = (takeValue() ?? '').split(',');
    else if (a.startsWith('--')) usageError(`unknown flag: ${a}`);
    else words.push(a);
  }
  return { help: false, flags, executionProfile, agentCapabilities, thoughts: words.join(' ').trim() } as const;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(usage);
    return;
  }
  const { flags, executionProfile, agentCapabilities, thoughts } = args;
  if (!thoughts) usageError(usage);

  const { provider, model } = flags;
  if (!provider || !model) {
    const missing = [!provider && '--provider', !model && '--model'].filter(Boolean).join(' and ');
    console.error(`missing ${missing}: choose a provider (${PROVIDERS.join(', ')}) and one of its models, e.g. --provider ollama --model qwen3:8b`);
    process.exit(2);
  }

  const executionCapabilities = resolveExecutionCapabilities(executionProfile, agentCapabilities);
  const catalog = loadCatalog(JSON.parse(readFileSync(join(root, 'knowledge/techniques', 'catalog.json'), 'utf8')));
  const env = { ...readEnvLocal(), ...process.env } as Record<string, string>;
  if (!PROVIDERS.includes(provider)) {
    console.error(`unknown provider ${provider}: ${PROVIDERS.join(', ')}`);
    process.exit(2);
  }


  let llm;
  try {
    llm = createLLMFromEnv(provider, model, env);
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  }
  const result = await runPipeline({
    thoughts,
    catalog,
    llm,
    mode: flags.deterministic ? 'deterministic' : 'llm',
    budgetCalls: flags.budget,
    executionCapabilities,
  });

  console.log(flags.json ? JSON.stringify(result, null, 2) : formatResult(result));
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  main().catch((e) => {
    console.error('error:', e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
