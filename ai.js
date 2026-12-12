// AI macro lookup via the Claude Code CLI, so it runs on a Claude subscription
// (whoever is logged in to `claude` as the user this server runs as).
// Usable as a module (lookup) or from the command line to check the setup:
//   node ai.js "2 eggs"
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MODEL = process.env.AI_MODEL || 'sonnet';
const TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS) || 60_000;
const MAX_CONCURRENT = 2;

const SYSTEM_PROMPT = `You are a nutrition database. The user names a food, ingredient or dish, optionally with a quantity.
Reply with ONLY a JSON object, no prose and no code fences:
{"name": string, "serving": string, "calories": number, "protein": number, "carbs": number, "fat": number}
- name: short, tidy name for the food log, including the quantity (e.g. "2 large eggs").
- serving: the amount the numbers are for, with weight in grams where sensible (e.g. "2 large eggs (100 g)").
- calories in kcal; protein, carbs and fat in grams, for exactly that serving. Round to 1 decimal.
- If no quantity is given, use one typical serving. Use standard nutrition-label values (USDA/UK CoFID style).
- Weights of meat, fish, rice, pasta etc. are as eaten (cooked) unless the user says raw/dry. Keep calories consistent with 4/4/9 kcal per g of protein/carbs/fat.
- Decide before answering; the serving field is a plain description, never reasoning.
- If the input is not a food, reply {"error": "short reason"}.`;

// systemd doesn't load your shell profile, so ~/.local/bin (where the native
// installer puts claude) is usually not on PATH. Look in the usual places.
function findClaude() {
  if (process.env.CLAUDE_BIN) return process.env.CLAUDE_BIN;
  const dirs = [
    ...(process.env.PATH || '').split(path.delimiter),
    path.join(os.homedir(), '.local', 'bin'),
    path.join(os.homedir(), '.claude', 'local'),
    path.join(os.homedir(), '.npm-global', 'bin'),
    '/usr/local/bin', '/usr/bin',
  ];
  for (const d of dirs) {
    const p = path.join(d, 'claude');
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch {}
  }
  return null;
}

const cache = new Map(); // lowercase query -> result
let running = 0;

function runClaude(query) {
  const bin = findClaude();
  if (!bin) return Promise.reject(new Error('Claude Code CLI not found on the server. Install it, or set CLAUDE_BIN.'));
  const args = [
    '-p', `Food: ${query}`,
    '--output-format', 'json',
    '--model', MODEL,
    '--system-prompt', SYSTEM_PROMPT,
    '--tools', '',              // no tools: it only needs to answer
    '--no-session-persistence',
    '--strict-mcp-config',      // ignore any MCP servers configured for this user
    '--setting-sources', '',    // ignore user/project settings and hooks
  ];
  return new Promise((resolve, reject) => {
    // Run from an empty temp dir so no CLAUDE.md or project files get picked up.
    execFile(bin, args, { cwd: os.tmpdir(), timeout: TIMEOUT_MS, maxBuffer: 1 << 20, env: process.env }, (err, stdout, stderr) => {
      let out;
      try { out = JSON.parse(stdout); } catch {}
      if (out && out.is_error) return reject(new Error(friendlyError(out.result || out.subtype)));
      if (err) {
        if (err.killed) return reject(new Error('AI lookup timed out'));
        return reject(new Error(friendlyError(stderr || stdout || err.message)));
      }
      if (!out || typeof out.result !== 'string') return reject(new Error('Unexpected reply from Claude CLI'));
      resolve(out.result);
    });
  });
}

function friendlyError(msg) {
  const s = String(msg).trim();
  if (/log ?in|auth|credential|401|invalid api key|oauth/i.test(s)) {
    return 'Claude CLI is not logged in on the server. Run `claude` once as the service user to sign in.';
  }
  return s.split('\n')[0].slice(0, 200) || 'AI lookup failed';
}

function parseReply(text) {
  const m = text.match(/\{[\s\S]*\}/); // tolerate stray prose or code fences
  if (!m) throw new Error('AI reply had no data');
  const j = JSON.parse(m[0]);
  if (j.error) throw new Error(String(j.error).slice(0, 200));
  const n = (v) => {
    const x = Number(v);
    return Number.isFinite(x) && x >= 0 ? Math.round(x * 10) / 10 : 0;
  };
  return {
    name: String(j.name || '').trim().slice(0, 100),
    serving: String(j.serving || '').trim().slice(0, 100),
    calories: n(j.calories), protein: n(j.protein), carbs: n(j.carbs), fat: n(j.fat),
  };
}

async function lookup(rawQuery) {
  const query = String(rawQuery || '').trim().replace(/\s+/g, ' ').slice(0, 120);
  if (!query) throw new Error('Type a food to look up');
  const key = query.toLowerCase();
  if (cache.has(key)) return cache.get(key);
  if (running >= MAX_CONCURRENT) throw new Error('AI is busy, try again in a moment');
  running++;
  try {
    const result = parseReply(await runClaude(query));
    if (!result.name) result.name = query;
    if (cache.size >= 500) cache.delete(cache.keys().next().value);
    cache.set(key, result);
    return result;
  } finally {
    running--;
  }
}

module.exports = { lookup, findClaude };

if (require.main === module) {
  const q = process.argv.slice(2).join(' ') || '2 eggs';
  console.log('claude binary:', findClaude() || 'NOT FOUND');
  console.log('model:', MODEL, '| query:', q);
  const t = Date.now();
  lookup(q).then(
    (r) => { console.log(r); console.log(`OK in ${Date.now() - t} ms`); },
    (e) => { console.error('FAILED:', e.message); process.exit(1); },
  );
}
