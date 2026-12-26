/**
 * Compiles codec/ to src/lib/codec/codec.wasm.
 *
 * The result is committed, so Rust is only needed when the crate changes.
 * With --check the script compares instead of writing, which CI uses to prove
 * that the committed file matches its source.
 */

import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const codec = fileURLToPath(new URL('../codec/', import.meta.url));
const built = `${codec}target/wasm32-unknown-unknown/release/qr_file_transfer_codec.wasm`;
const committed = fileURLToPath(new URL('../src/lib/codec/codec.wasm', import.meta.url));

// Panic messages hold source paths. Without this the file would differ per machine.
const cargoHome = process.env.CARGO_HOME ?? `${homedir()}/.cargo`;
// Every browser that can run the receiver has had SIMD for longer than the rest it needs.
const RUSTFLAGS = ['-Ctarget-feature=+simd128', `--remap-path-prefix=${cargoHome}=/cargo`, `--remap-path-prefix=${codec}=/codec/`].join(' ');

execFileSync('cargo', ['build', '--release', '--locked', '--target', 'wasm32-unknown-unknown'], {
  cwd: codec,
  stdio: 'inherit',
  env: { ...process.env, RUSTFLAGS },
});

if (process.argv.includes('--check')) {
  if (!readFileSync(built).equals(readFileSync(committed))) {
    console.error('codec.wasm is out of date, run "npm run build:wasm" and commit the result.');
    process.exit(1);
  }
  console.log('codec.wasm matches its source.');
} else {
  copyFileSync(built, committed);
  console.log(`codec.wasm: ${statSync(committed).size} bytes`);
}
