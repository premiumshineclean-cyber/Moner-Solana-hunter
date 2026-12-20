// Regenerates tests/fixtures/screen_reference.json by running the owner's
// original Python screen over the shared cases. The Python file lives in the
// owner's private skill folder and is not part of this repository:
//   SCREEN_TOKEN_PY=/path/to/meme-coin-hunter/scripts/screen_token.py node tests/tools/gen_screen_reference.mjs
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { screenCases } from '../screen-cases.mjs';

const COUNT = 2500;
const SEED = 20261220;
const py = process.env.SCREEN_TOKEN_PY;
if (!py) throw new Error('set SCREEN_TOKEN_PY to the original screen_token.py');

const dir = mkdtempSync(join(tmpdir(), 'screen-'));
const inFile = join(dir, 'in.json');
const outFile = join(dir, 'out.json');
writeFileSync(inFile, JSON.stringify(screenCases(COUNT, SEED)));
const runner = [
  'import importlib.util, json, sys',
  "spec = importlib.util.spec_from_file_location('screen_token', sys.argv[1])",
  'm = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
  'cases = json.load(open(sys.argv[2]))',
  "json.dump([m.screen(c) for c in cases], open(sys.argv[3], 'w'), ensure_ascii=False)",
].join('\n');
execFileSync('python3', ['-I', '-c', runner, py, inFile, outFile], { stdio: 'inherit' });
const results = JSON.parse(readFileSync(outFile, 'utf8'));

const texts = [];
const idx = (s) => {
  let i = texts.indexOf(s);
  if (i < 0) { texts.push(s); i = texts.length - 1; }
  return i;
};
const expected = results.map((r) => [
  idx(r.verdict),
  r.hard_red_flags.map(idx),
  r.warnings.map(idx),
  r.unknown_required.map(idx),
  r.notes.map(idx),
]);
writeFileSync(
  new URL('../fixtures/screen_reference.json', import.meta.url),
  JSON.stringify({ source: 'meme-coin-hunter/scripts/screen_token.py', seed: SEED, count: COUNT, texts, expected }),
);
console.log(`wrote ${COUNT} cases, ${texts.length} distinct strings`);
