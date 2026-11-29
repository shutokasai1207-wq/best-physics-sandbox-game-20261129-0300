// Girder Grove — hand-in program (Node 22, standard library only).
// Copies game/ and screenshots/ into the output directory and writes
// dossier.json with buildDossier from vendor/makefun-game.ts.
// The output directory is created with mkdirSync only; nothing is deleted.
import { buildDossier, DossierError } from './vendor/makefun-game.ts';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

const ROOT = dirname(fileURLToPath(import.meta.url));
const OUT = process.env.MAKEFUN_OUTPUT_DIR || '/output';

const CAPS = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

function fail(refusals: string[]): never {
  for (const r of refusals) console.error('refused: ' + r);
  process.exit(1);
}

// Walk a directory tree, returning plain files with posix-style paths.
function walk(dir: string, base: string): { rel: string; abs: string; bytes: number }[] {
  const out: { rel: string; abs: string; bytes: number }[] = [];
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    const abs = join(dir, e.name);
    const rel = relative(base, abs).split(/[\\/]/).join('/');
    if (e.isDirectory()) {
      out.push(...walk(abs, base));
    } else if (e.isFile()) {
      out.push({ rel, abs, bytes: statSync(abs).size });
    } else {
      out.push({ rel, abs, bytes: -1 }); // symlink / special: refused below
    }
  }
  return out;
}

// Our own pre-flight checks, so a refusal lists every problem at once.
function refusalReport(gameDir: string, shotsDir: string): string[] {
  const refusals: string[] = [];
  if (!existsSync(join(gameDir, 'index.html'))) {
    refusals.push('game/: no index.html at its root');
  }
  if (existsSync(gameDir)) {
    const files = walk(gameDir, gameDir);
    let dirs = 0;
    const countDirs = (d: string): void => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) { dirs++; countDirs(join(d, e.name)); }
      }
    };
    countDirs(gameDir);
    if (files.length + dirs > CAPS.game_max_files) {
      refusals.push(`game/: ${files.length + dirs} files and directories, over the ${CAPS.game_max_files} limit`);
    }
    let total = 0;
    for (const f of files) {
      total += Math.max(0, f.bytes);
      if (f.bytes < 0) refusals.push(`game/${f.rel}: not a plain file`);
      if (Buffer.byteLength(f.rel, 'utf8') > CAPS.game_path_max_bytes) {
        refusals.push(`game/${f.rel}: path over ${CAPS.game_path_max_bytes} bytes`);
      }
    }
    if (total > CAPS.game_max_bytes) {
      refusals.push(`game/: ${total} bytes in all, over the ${CAPS.game_max_bytes} limit`);
    }
    const index = join(gameDir, 'index.html');
    if (existsSync(index) && statSync(index).size > 1048576) {
      refusals.push('game/index.html: over the 1 MiB limit');
    }
  } else {
    refusals.push('game/: no such directory');
  }
  if (!existsSync(shotsDir)) {
    refusals.push('screenshots/: no such directory');
  } else {
    const names = readdirSync(shotsDir).filter((n) => !n.startsWith('.'));
    if (names.length < 3 || names.length > CAPS.screenshots.max) {
      refusals.push(`screenshots/: ${names.length} images, need 3 to ${CAPS.screenshots.max}`);
    }
    for (const n of names) {
      if (!/^[A-Za-z0-9._-]{1,128}$/.test(n) || n.startsWith('-')) {
        refusals.push(`screenshots/${n}: bad file name`);
        continue;
      }
      const p = join(shotsDir, n);
      const st = statSync(p);
      if (!st.isFile()) { refusals.push(`screenshots/${n}: not a plain file`); continue; }
      if (st.size > CAPS.screenshots.max_bytes) {
        refusals.push(`screenshots/${n}: ${st.size} bytes, over the ${CAPS.screenshots.max_bytes} limit`);
      }
      const head = readFileSync(p).subarray(0, 8);
      const isPng = head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
      const isJpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
      if (!isPng && !isJpeg) refusals.push(`screenshots/${n}: not a PNG or JPEG`);
    }
  }
  return refusals;
}

function main(): void {
  const gameDir = join(ROOT, 'game');
  const shotsDir = join(ROOT, 'screenshots');

  const pre = refusalReport(gameDir, shotsDir);
  if (pre.length > 0) fail(pre);

  mkdirSync(OUT, { recursive: true });
  const outGame = join(OUT, 'game');
  const outShots = join(OUT, 'screenshots');
  mkdirSync(outGame, { recursive: true });
  mkdirSync(outShots, { recursive: true });

  // Copy the entry's own files into the output directory.
  cpSync(gameDir, outGame, { recursive: true });
  cpSync(shotsDir, outShots, { recursive: true });

  let dossier: Uint8Array;
  try {
    dossier = buildDossier(OUT, CAPS);
  } catch (e) {
    if (e instanceof DossierError) {
      console.error('refused: ' + (e as Error).message);
      process.exit(1);
    }
    throw e;
  }
  writeFileSync(join(OUT, 'dossier.json'), dossier);
  console.log(`wrote ${join(OUT, 'dossier.json')} (${dossier.length} bytes)`);
  console.log(`game/ and screenshots/ copied to ${OUT}`);
}

main();
