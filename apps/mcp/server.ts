import { EXECUTION_PROFILES, resolveExecutionCapabilities } from '../../core/prompts/prompt-defaults.ts';
import { CAPABILITIES } from '../../core/shared/types.ts';
/** Prompta as an MCP server (stdio, newline-delimited JSON-RPC 2.0). No SDK, same as the rest of the pipeline.
 *
 *  Agents call it with their current conversation as context:
 *  - improve_prompt: rough request + context → ready prompt built by the Prompta pipeline;
 *  - suggest_next_prompts: context → a few ready next messages grounded in where the work stands;
 *  - review_skill: a SKILL.md (its path, or its text) → a verdict and what fails, checked against the official
 *    skill rules. It reads; it never writes the file back.
 *
 *  LLM settings come from the environment (or .env.local in the repo root):
 *  PROMPTA_PROVIDER=ollama|openai|gemini, PROMPTA_MODEL, PROMPTA_API_KEY, PROMPTA_BASE_URL.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { loadCatalog } from '../../core/prompts/catalog.ts';
import { composeThoughts } from '../../core/context/context.ts';
import { runPipeline } from '../../core/prompts/index.ts';
import { parseTarget } from '../../core/providers/target.ts';
import { apiKeyEnv, createLLM, isLocalHost, PROVIDERS } from '../../core/providers/llm.ts';
import type { Provider } from '../../core/providers/llm.ts';
import { suggestNextPrompts } from '../../core/prompts/suggest.ts';
import { folderFiles, MAX_FILE_INPUT, MAX_REVIEW_FILES, readSkillFolder } from '../../core/skills/skill-folder.ts';
import type { SkillFolder } from '../../core/skills/skill-folder.ts';
import { reviewSkill } from '../../core/skills/skill-review.ts';
import type { ReviewFinding, SkillReviewResult } from '../../core/skills/skill-review.ts';
import type { SkillSurface } from '../../core/skills/skill-rules.ts';
import type { Catalog, LLM, PipelineResult } from '../../core/shared/types.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const SERVER_INFO = { name: 'prompta', version: '0.1.3' };
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const TARGETS = ['auto', 'claude', 'chatgpt', 'gemini', 'grok', 'hermes'] as const;
type Target = (typeof TARGETS)[number];

type Json = Record<string, unknown>;
interface RpcMessage { jsonrpc?: string; id?: string | number | null; method?: unknown; params?: unknown }
export type Send = (message: Json) => void;

const TOOLS = [
  {
    name: 'improve_prompt',
    title: 'Improve a prompt with Prompta',
    description:
      'Turn the user\'s rough request into a well-structured, ready-to-send prompt using Prompta (official provider prompting rules or a prompting-technique catalog). '
      + 'Pass the recent conversation as `context` so the prompt fits the current situation. Show the returned prompt to the user; do not execute it unless they ask.',
    inputSchema: {
      type: 'object',
      properties: {
        request: { type: 'string', description: 'What the user wants, in their own words (draft prompt or wish).' },
        context: { type: 'string', description: 'Relevant recent conversation: user messages, what was done, files, errors. Plain text.' },
        target: { type: 'string', enum: [...TARGETS], description: 'Model the prompt is for. auto = generic technique catalog.' },
        execution_profile: { type: 'string', enum: [...EXECUTION_PROFILES], description: 'Environment where the finished prompt will run. Default: universal.' },
        agent_capabilities: { type: 'array', items: { type: 'string', enum: [...CAPABILITIES] }, description: 'With execution_profile agent: the capabilities the agent has. Unlisted ones are treated as unavailable.' },
        variants: { type: 'integer', minimum: 1, maximum: 3, description: 'How many alternative prompts to return (default 1).' },
      },
      required: ['request'],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'suggest_next_prompts',
    title: 'Suggest next prompts',
    description:
      'Given the conversation so far, propose the most useful next messages the user could send (fix what failed, verify unverified work, clarify, next step). '
      + 'Pass a faithful transcript or summary as `context`, including errors and open questions. Present the suggestions to the user to choose from.',
    inputSchema: {
      type: 'object',
      properties: {
        context: { type: 'string', description: 'The conversation so far (transcript or faithful summary).' },
        goal: { type: 'string', description: 'Optional: what the user ultimately wants.' },
        target: { type: 'string', description: 'Optional: who receives the message, e.g. "Claude Code".' },
        language: { type: 'string', description: 'Language the user writes in, e.g. "ru" or "en". Pass it whenever known.' },
        count: { type: 'integer', minimum: 1, maximum: 5, description: 'Number of suggestions (default 3).' },
      },
      required: ['context'],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  {
    name: 'review_skill',
    title: 'Check an agent skill',
    description:
      'Check an existing agent skill (SKILL.md) against the official skill rules and the "before publishing" checklist: name, description, '
      + 'triggering, concrete values, secrets, structure. Returns a verdict (accept, revise or reject) and each failing item with a quote, why and what to change. '
      + 'Give `path` (absolute, the SKILL.md or its folder: the files next to it are read too, without secrets or binaries) or `skill` (the text) with optional `files`. '
      + 'Read-only: it never changes the file. Show the findings to the user and fix them only if they ask.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path to the SKILL.md or the folder that holds it.' },
        skill: { type: 'string', description: 'The SKILL.md text, when there is no path.' },
        files: { type: 'object', additionalProperties: { type: 'string' }, description: 'With `skill`: the files next to it, by relative path (references/x.md → text).' },
        intent: { type: 'string', description: 'What the skill is for, in the user\'s words. With it, the check also asks whether the skill covers that task.' },
        surface: { type: 'string', enum: ['portable', 'claudeCode'], description: 'Where it must work: portable (any agent, the open standard) or claudeCode (may use Claude Code-only keys). Default: read from its frontmatter.' },
      },
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
];

class ToolInputError extends Error {}

function str(args: Json, key: string, required = false): string | undefined {
  const v = args[key];
  if (v === undefined || v === null) {
    if (required) throw new ToolInputError(`"${key}" is required.`);
    return undefined;
  }
  if (typeof v !== 'string') throw new ToolInputError(`"${key}" must be a string.`);
  if (required && !v.trim()) throw new ToolInputError(`"${key}" must not be empty.`);
  return v;
}

function int(args: Json, key: string, min: number, max: number, fallback: number): number {
  const v = args[key];
  if (v === undefined || v === null) return fallback;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new ToolInputError(`"${key}" must be an integer from ${min} to ${max}.`);
  return v;
}

function formatImprove(result: PipelineResult): { text: string; structured: Json } {
  const prompts = [
    { name: result.choice.name, prompt: result.synthesis.prompt },
    ...(result.alternatives ?? []).map((a, i) => ({ name: `${a.choice.name} · variant ${i + 2}`, prompt: a.synthesis.prompt })),
  ];
  const warnings = [...new Set([result.synthesis, ...(result.alternatives ?? []).map((a) => a.synthesis)].flatMap((s) => s.warnings))];
  const missing = result.synthesis.missing;
  const parts = prompts.map((p, i) => `${prompts.length > 1 ? `## Variant ${i + 1}: ` : '## '}${p.name}\n\n${p.prompt}`);
  if (missing.length) parts.push(`Missing information: ${missing.join(', ')}`);
  if (warnings.length) parts.push(`Notes: ${warnings.join(' ')}`);
  return {
    text: `Topic: ${result.brief.topic ?? result.brief.goal}\n\n${parts.join('\n\n')}`,
    structured: { topic: result.brief.topic ?? result.brief.goal, technique: result.choice.key, prompts, missing, warnings },
  };
}

const quoted = (f: ReviewFinding) => `${f.quote ? `\n   Where: "${f.quote}"` : ''}${f.reason ? `\n   Why: ${f.reason}` : ''}${f.fix ? `\n   Change: ${f.fix}` : ''}`;

function formatReview(r: SkillReviewResult, skipped?: SkillFolder['skipped']): { text: string; structured: Json } {
  const fails = (severity: string) => r.findings.filter((f) => f.status === 'fail' && f.severity === severity);
  const required = fails('required');
  const advice = fails('advice');
  const unchecked = r.findings.filter((f) => f.status === 'unchecked');
  const meaning = { accept: 'ready to use', revise: 'fix the required items below', reject: 'the file breaks the skill format' }[r.verdict];
  const out = [`Verdict: ${r.verdict} (${meaning}). Skill "${r.name || '?'}", checked as ${r.surface}.`];
  if (r.check.errors.length) out.push(`Format errors:\n${r.check.errors.map((e) => `- ${e}`).join('\n')}`);
  if (r.check.leftovers.length) out.push(`Unfilled template lines:\n${r.check.leftovers.map((e) => `- ${e}`).join('\n')}`);
  out.push(required.length
    ? `Required, failing (${required.length}):\n${required.map((f, i) => `${i + 1}. [${f.id}] ${f.text}${quoted(f)}`).join('\n')}`
    : 'Required: all pass.');
  if (advice.length) out.push(`Advice, failing (${advice.length}; does not change the verdict):\n${advice.map((f, i) => `${i + 1}. [${f.id}] ${f.text}${quoted(f)}`).join('\n')}`);
  const notes = [...r.check.warnings, ...r.check.structure];
  if (notes.length) out.push(`Notes:\n${notes.map((e) => `- ${e}`).join('\n')}`);
  if (unchecked.length) out.push(`Not checked (the model gave no mark): ${unchecked.map((f) => f.id).join(', ')}`);
  if (r.tests?.tasks?.length) out.push(`Its folder has ${r.tests.tasks.length} test task(s) in ${r.tests.from ?? 'evals/'}; Prompta's Skill tab runs them with and without the skill.`);
  const left = skipped ? [
    skipped.secrets && `${skipped.secrets} file(s) that may hold secrets`,
    skipped.binaries && `${skipped.binaries} binary file(s)`,
    skipped.overCap && `${skipped.overCap} file(s) past the ${MAX_REVIEW_FILES}-file cap`,
  ].filter(Boolean) : [];
  out.push(`Read: SKILL.md${Object.keys(r.files).length ? ` and ${Object.keys(r.files).length} file(s) next to it` : ''}.${left.length ? ` Not read, so not checked: ${left.join(', ')}.` : ''}`);
  return {
    text: out.join('\n\n'),
    structured: {
      verdict: r.verdict, name: r.name, surface: r.surface,
      check: { valid: r.check.valid, errors: r.check.errors, warnings: r.check.warnings, leftovers: r.check.leftovers, structure: r.check.structure },
      findings: r.findings.map(({ id, text, severity, status, quote, reason, fix, source_url }) => ({ id, text, severity, status, quote, reason, fix, ...(source_url ? { source_url } : {}) })),
      files: Object.keys(r.files),
      ...(skipped ? { skipped } : {}),
      ruleSetVersion: r.ruleSetVersion,
    },
  };
}

export interface ServerDeps {
  /** Created lazily so tools/list works even before an LLM is configured. */
  getLLM: () => Promise<LLM>;
  getCatalog: () => Catalog;
}

export function createServer(deps: ServerDeps) {
  async function callTool(name: string, args: Json, progress: (p: number, msg: string) => void): Promise<Json> {
    if (name === 'improve_prompt') {
      const request = str(args, 'request', true)!;
      const target = (str(args, 'target') ?? 'auto') as Target;
      if (!TARGETS.includes(target)) throw new ToolInputError(`"target" must be one of: ${TARGETS.join(', ')}.`);
      const variants = int(args, 'variants', 1, 3, 1);
      let executionCapabilities;
      try {
        executionCapabilities = resolveExecutionCapabilities(str(args, 'execution_profile'), args.agent_capabilities);
      } catch (error) {
        throw new ToolInputError(error instanceof Error ? error.message : String(error));
      }
      const llm = await deps.getLLM();
      const result = await runPipeline({
        thoughts: composeThoughts(request, str(args, 'context')),
        catalog: target === 'auto' ? deps.getCatalog() : { version: 'official-only', techniques: [] },
        llm,
        variants,
        executionCapabilities,
        target: target === 'auto' ? undefined : parseTarget(target),
        onProgress: progress,
      });
      const { text, structured } = formatImprove(result);
      return { content: [{ type: 'text', text }], structuredContent: structured };
    }
    if (name === 'suggest_next_prompts') {
      const context = str(args, 'context', true)!;
      const count = int(args, 'count', 1, 5, 3);
      const llm = await deps.getLLM();
      progress(10, 'Reading the conversation');
      const suggestions = await suggestNextPrompts({ context, goal: str(args, 'goal'), target: str(args, 'target'), language: str(args, 'language'), count, llm });
      const text = suggestions.map((s, i) => `## ${i + 1}. ${s.title}\nWhy: ${s.why}\n\n${s.prompt}`).join('\n\n');
      return { content: [{ type: 'text', text }], structuredContent: { suggestions } };
    }
    if (name === 'review_skill') {
      const path = str(args, 'path');
      const text = str(args, 'skill');
      if (path?.trim() && text?.trim()) throw new ToolInputError('Give "path" or "skill", not both.');
      if (!path?.trim() && !text?.trim()) throw new ToolInputError('Give "path" (the SKILL.md or its folder) or "skill" (its text).');
      const surface = str(args, 'surface');
      if (surface !== undefined && surface !== 'portable' && surface !== 'claudeCode') throw new ToolInputError('"surface" must be "portable" or "claudeCode".');
      if (args.files !== undefined && (args.files === null || typeof args.files !== 'object' || Array.isArray(args.files))) {
        throw new ToolInputError('"files" must be an object of relative path → text.');
      }
      let folder: SkillFolder | undefined;
      if (path?.trim()) {
        if (args.files !== undefined) throw new ToolInputError('"files" goes with "skill"; with "path" the folder is read.');
        try { folder = readSkillFolder(path.trim()); } catch (e) { throw new ToolInputError((e as Error).message); }
      }
      const llm = await deps.getLLM();
      progress(10, 'Checking the skill against the rules');
      const result = await reviewSkill({
        skill: folder ? folder.skill : text!.slice(0, MAX_FILE_INPUT),
        files: folder ? folder.files : folderFiles(args.files),
        ...(surface ? { surface: surface as SkillSurface } : {}),
        intent: str(args, 'intent')?.slice(0, 4000),
        llm,
      });
      progress(100, `Verdict: ${result.verdict}`);
      const { text: out, structured } = formatReview(result, folder?.skipped);
      return { content: [{ type: 'text', text: out }], structuredContent: structured };
    }
    throw new RpcError(-32602, `Unknown tool: ${name}`);
  }

  /** Handles one incoming message; replies go through `send` (also used for progress notifications). */
  async function handle(msg: RpcMessage, send: Send): Promise<void> {
    const isRequest = msg.id !== undefined && msg.id !== null;
    const reply = (body: Json) => isRequest && send({ jsonrpc: '2.0', id: msg.id, ...body });
    if (typeof msg !== 'object' || msg === null || typeof msg.method !== 'string') {
      reply({ error: { code: -32600, message: 'Invalid request' } });
      return;
    }
    const params = (msg.params && typeof msg.params === 'object' ? msg.params : {}) as Json;
    try {
      switch (msg.method) {
        case 'initialize': {
          const asked = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
          reply({ result: {
            protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: SERVER_INFO,
            instructions: 'Prompta writes prompts and checks agent skills. Use suggest_next_prompts when the user asks what to do or say next; use improve_prompt to turn a rough request into a strong prompt; for both, pass the relevant conversation as context. Use review_skill to check a SKILL.md before it is shipped or when the user asks whether a skill is well made.',
          } });
          return;
        }
        case 'ping':
          reply({ result: {} });
          return;
        case 'tools/list':
          reply({ result: { tools: TOOLS } });
          return;
        case 'tools/call': {
          const name = params.name;
          if (typeof name !== 'string') throw new RpcError(-32602, 'Tool name is required.');
          const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Json;
          const token = (params._meta as Json | undefined)?.progressToken;
          const progress = (p: number, message: string) => {
            if (token !== undefined) send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: p, total: 100, message } });
          };
          try {
            reply({ result: await callTool(name, args, progress) });
          } catch (error) {
            if (error instanceof RpcError) throw error;
            // Tool failures are results, so the agent can read and report them.
            reply({ result: { isError: true, content: [{ type: 'text', text: `Prompta error: ${error instanceof Error ? error.message : String(error)}` }] } });
          }
          return;
        }
        default:
          if (msg.method.startsWith('notifications/')) return;
          throw new RpcError(-32601, `Method not found: ${msg.method}`);
      }
    } catch (error) {
      const code = error instanceof RpcError ? error.code : -32603;
      reply({ error: { code, message: error instanceof Error ? error.message : String(error) } });
    }
  }

  return { handle };
}

class RpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

function readEnvLocal(): Record<string, string> {
  const path = join(root, '.env.local');
  if (!existsSync(path)) return {};
  return Object.fromEntries(
    readFileSync(path, 'utf8').split('\n').map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && l.includes('='))
      .map((l) => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')]; }),
  );
}

/** The desktop app's current generator (Settings → Model & API), written to generator.json; never holds the key. */
export interface AppGenerator { provider: string; keychain_account: string; model: string; base_url: string }

export function appStatePath(env: Record<string, string | undefined>): string {
  return env.PROMPTA_STATE_FILE || join(homedir(), 'Library', 'Application Support', 'Prompta', 'generator.json');
}

/** The app's choice and the file's modification time (to notice changes), or undefined when there is no valid file. */
export function readAppGenerator(path: string): { state: AppGenerator; mtime: number } | undefined {
  try {
    const mtime = statSync(path).mtimeMs;
    const state = JSON.parse(readFileSync(path, 'utf8')) as AppGenerator;
    return state && typeof state.provider === 'string' ? { state, mtime } : undefined;
  } catch { return undefined; }
}

/** The key the app saved with "Remember in Keychain"; "" without one. No shell: the account is an argument. */
export function keychainKey(account: string): string {
  if (process.platform !== 'darwin' || !account) return '';
  try {
    return execFileSync('security', ['find-generic-password', '-s', 'Prompta', '-a', account, '-w'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim();
  } catch { return ''; }
}

/** A personal provider's key from apps/desktop/providers.local.json (its key_env, then api_key), as the app reads it. */
function localProviderKey(account: string, env: Record<string, string | undefined>): string {
  try {
    const data = JSON.parse(readFileSync(join(root, 'apps/desktop/providers.local.json'), 'utf8')) as { providers?: { key?: string; key_env?: string; api_key?: string }[] };
    const item = data.providers?.find((p) => p.key === account);
    return (item?.key_env && env[item.key_env]) || item?.api_key || '';
  } catch { return ''; }
}

/** The LLM the app is set to: its provider, model and URL; the key from env, Keychain or providers.local.json. */
export async function llmFromApp(state: AppGenerator, env: Record<string, string | undefined>,
  deps: { keychain?: (account: string) => string; fetchImpl?: typeof fetch } = {}): Promise<LLM> {
  const provider = state.provider as Provider;
  if (!PROVIDERS.includes(provider)) throw new Error(`Prompta's Model & API names an unknown provider "${state.provider}".`);
  const apiKey = env.PROMPTA_API_KEY || (provider === 'ollama' ? ''
    : (deps.keychain ?? keychainKey)(state.keychain_account) || localProviderKey(state.keychain_account, env));
  if (!state.model) {
    // The app's own choice wins; only an empty model falls back to the first local Ollama model.
    return llmFromEnv({ PROMPTA_PROVIDER: provider, PROMPTA_BASE_URL: state.base_url || undefined, PROMPTA_API_KEY: apiKey || undefined }, deps.fetchImpl);
  }
  const localServer = provider === 'openai' && !!state.base_url && isLocalHost(state.base_url);
  if (provider !== 'ollama' && !apiKey && !localServer) {
    throw new Error(`No API key for ${state.keychain_account}: in Prompta → Settings → Model & API, turn on "Remember in Keychain".`);
  }
  return createLLM({ provider, model: state.model, apiKey: apiKey || undefined, baseUrl: state.base_url || undefined });
}

/** The server's LLM, built once and reused. Installed by the app (PROMPTA_FOLLOW_APP), it follows the app's
 *  Model & API choice and is rebuilt whenever generator.json changes; without that file, or without the flag,
 *  the environment decides as before. */
export function llmSource(env: Record<string, string | undefined>, deps: Parameters<typeof llmFromApp>[2] = {}): () => Promise<LLM> {
  let llm: Promise<LLM> | undefined;
  let seen = -1;
  const follow = !!env.PROMPTA_FOLLOW_APP;
  return () => {
    const app = follow ? readAppGenerator(appStatePath(env)) : undefined;
    if (app && app.mtime !== seen) { seen = app.mtime; llm = undefined; }
    llm ??= (app ? llmFromApp(app.state, env, deps) : llmFromEnv(env, deps.fetchImpl)).catch((e) => { llm = undefined; throw e; });
    return llm;
  };
}

/** Builds the LLM from the environment; with Ollama and no model set, picks the first local model. */
export async function llmFromEnv(env: Record<string, string | undefined>, fetchImpl: typeof fetch = fetch): Promise<LLM> {
  const provider = (env.PROMPTA_PROVIDER || 'ollama') as Provider;
  if (!PROVIDERS.includes(provider)) throw new Error(`PROMPTA_PROVIDER must be one of ${PROVIDERS.join(', ')} (got "${provider}").`);
  const baseUrl = env.PROMPTA_BASE_URL || undefined;
  const keyName = apiKeyEnv(provider);
  const apiKey = env.PROMPTA_API_KEY || (keyName ? env[keyName] : undefined);
  let model = env.PROMPTA_MODEL || '';
  if (!model && provider === 'ollama') {
    try {
      const res = await fetchImpl(`${baseUrl ?? 'http://localhost:11434'}/api/tags`);
      const data = (await res.json()) as { models?: { name?: string; remote_host?: string }[] };
      // Never auto-pick a cloud-proxied model (it would ship conversations off the machine) or an embedding model.
      model = data.models?.find((m) => typeof m.name === 'string' && !m.remote_host
        && !/[:-]cloud\b/i.test(m.name) && !/embed|bge-|rerank/i.test(m.name))?.name ?? '';
    } catch { /* reported below */ }
    if (!model) throw new Error('No local Ollama chat model found. Start Ollama and pull a model, or set PROMPTA_MODEL.');
  }
  if (!model) throw new Error('Set PROMPTA_MODEL for the Prompta MCP server.');
  if (provider !== 'ollama' && !apiKey) throw new Error(`Set PROMPTA_API_KEY for provider ${provider}.`);
  return createLLM({ provider, model, apiKey, baseUrl });
}

function main() {
  // stdout carries protocol messages only; any stray log would corrupt the stream.
  console.log = console.info = console.debug = (...args: unknown[]) => console.error(...args);
  const env = { ...readEnvLocal(), ...process.env };
  const getLLM = llmSource(env);
  let catalog: Catalog | undefined;
  const server = createServer({
    getLLM,
    getCatalog: () => (catalog ??= loadCatalog(JSON.parse(readFileSync(join(root, 'knowledge/techniques', 'catalog.json'), 'utf8')))),
  });
  const send: Send = (message) => { process.stdout.write(`${JSON.stringify(message)}\n`); };

  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: string) => {
    buffer += chunk;
    let newline: number;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line) continue;
      let msg: RpcMessage;
      try {
        msg = JSON.parse(line) as RpcMessage;
      } catch {
        send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        continue;
      }
      // Requests run concurrently: a slow generation must not block ping or tools/list.
      void server.handle(msg, send);
    }
  });
  process.stdin.on('end', () => process.exit(0));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
