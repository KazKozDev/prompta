import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('./cli.ts', import.meta.url));
const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 20_000 });

test('asks for both provider and model when neither is given', () => {
  const { status, stderr } = run('sort emails');
  assert.equal(status, 2);
  assert.match(stderr, /missing --provider and --model/);
  assert.match(stderr, /ollama/);
});

test('asks for a model when only the provider is given', () => {
  const { status, stderr } = run('sort emails', '--provider', 'ollama');
  assert.equal(status, 2);
  assert.match(stderr, /missing --model/);
});

test('asks for a provider when only the model is given', () => {
  const { status, stderr } = run('sort emails', '--model', 'qwen3:8b');
  assert.equal(status, 2);
  assert.match(stderr, /missing --provider/);
});

test('treats a flag without a value as missing', () => {
  const { status, stderr } = run('sort emails', '--provider', 'ollama', '--model');
  assert.equal(status, 2);
  assert.match(stderr, /missing --model/);
});

test('rejects an unknown provider', () => {
  const { status, stderr } = run('sort emails', '--provider', 'nope', '--model', 'x');
  assert.equal(status, 2);
  assert.match(stderr, /unknown provider nope/);
});

test('prints help to stdout without a request or model', () => {
  for (const flag of ['--help', '-h']) {
    const { status, stdout, stderr } = run(flag);
    assert.equal(status, 0, stderr);
    assert.match(stdout, /^usage: .*--provider.*--model/);
    assert.equal(stderr, '');
  }
});

test('names an unknown flag instead of passing it through as prompt text', () => {
  for (const args of [['--detreministic'], ['--model', '--detreministic']]) {
    const { status, stdout, stderr } = run('sort emails', ...args);
    assert.equal(status, 2);
    assert.equal(stdout, '');
    assert.match(stderr, /unknown flag.*--detreministic/i);
  }
});

test('rejects missing, nonnumeric, fractional and out-of-range budgets', () => {
  for (const args of [[], ['abc'], ['1.5'], ['0'], ['-1'], ['9007199254740993']]) {
    const { status, stdout, stderr } = run('sort emails', '--budget', ...args);
    assert.equal(status, 2);
    assert.equal(stdout, '');
    assert.match(stderr, /--budget.*positive integer/);
  }
});

test('accepts a positive budget before checking provider and model', () => {
  const { status, stderr } = run('--budget', '3', 'sort emails');
  assert.equal(status, 2);
  assert.match(stderr, /missing --provider and --model/);
});

test('takes flag-like words after -- as the request', () => {
  const { status, stdout, stderr } = run('--', '--help', '--example');
  assert.equal(status, 2);
  assert.equal(stdout, '');
  assert.match(stderr, /missing --provider and --model/);
});
