/**
 * Compiles codec/ and packer/ to the .wasm files in src/lib/.
 *
 * The results are committed, so Rust is only needed when a crate changes.
 * With --check the script compares instead of writing, which CI uses to prove
 * that the committed files match their source.
 */

import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

/** Most memory the packer may take. Damaged data then ends in an error, not in a crashed tab. */
const PACKER_MEMORY = 1 << 30;

const CRATES = [
  { name: 'codec', target: 'wasm32-unknown-unknown', flags: [] },
  { name: 'packer', target: 'wasm32-wasip1', flags: [`-Clink-arg=--max-memory=${PACKER_MEMORY}`] },
];

const check = process.argv.includes('--check');
// Panic messages hold source paths. Without this the file would differ per machine.
const cargoHome = process.env.CARGO_HOME ?? `${homedir()}/.cargo`;

for (const { name, target, flags } of CRATES) {
  const crate = fileURLToPath(new URL(`../${name}/`, import.meta.url));
  const built = `${crate}target/${target}/release/qr_file_transfer_${name}.wasm`;
  const committed = fileURLToPath(new URL(`../src/lib/${name}/${name}.wasm`, import.meta.url));

  const RUSTFLAGS = [
    // Every browser that can run the receiver has had SIMD for longer than the rest it needs.
    '-Ctarget-feature=+simd128',
    `--remap-path-prefix=${cargoHome}=/cargo`,
    `--remap-path-prefix=${crate}=/${name}/`,
    ...flags,
  ].join(' ');
  execFileSync('cargo', ['build', '--release', '--locked', '--target', target], {
    cwd: crate,
    stdio: 'inherit',
    env: { ...process.env, RUSTFLAGS },
  });

  if (!check) {
    copyFileSync(built, committed);
    console.log(`${name}.wasm: ${statSync(committed).size} bytes`);
  } else if (readFileSync(built).equals(readFileSync(committed))) {
    console.log(`${name}.wasm matches its source.`);
  } else {
    console.error(`${name}.wasm is out of date, run "npm run build:wasm" and commit the result.`);
    process.exitCode = 1;
  }
}
