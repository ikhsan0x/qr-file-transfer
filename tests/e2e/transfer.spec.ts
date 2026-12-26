import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Browser } from '@playwright/test';
import { PHONE_30 } from '../../scripts/camera.ts';
import { Assembler } from '../../src/lib/assembler.ts';
import { unpackContainer } from '../../src/lib/container.ts';
import { film, loadCodec, testFile, type Film } from '../../scripts/film.ts';
import { loadScanner, toPicture } from '../unit/helpers.ts';
import { launch, SITE } from './browser.ts';

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

let folder: string;
let browser: Browser | undefined;

test.beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), 'qr-film-'));
});

test.afterEach(async () => {
  await browser?.close();
  browser = undefined;
});

test.afterAll(() => {
  rmSync(folder, { recursive: true, force: true });
});

function plan(change: Partial<Film>): Film {
  return {
    path: join(folder, `${change.name}.y4m`),
    bytes: 200_000,
    name: 'film.bin',
    seed: 5,
    level: 2,
    settings: PHONE_30,
    seconds: 4,
    ...change,
  };
}

test('a filmed transfer arrives intact and keeps its name', async () => {
  const shot = plan({ name: 'laporan akhir.bin' });
  await film(shot);
  browser = await launch(shot.path);
  const page = await browser.newPage({ acceptDownloads: true, locale: 'id-ID' });
  await page.goto(`${SITE}#receive`);
  await page.getByRole('button', { name: 'Buka kamera' }).click();
  await expect(page.getByRole('heading', { name: 'File diterima utuh' })).toBeVisible({ timeout: 60_000 });

  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Simpan file' }).click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe('laporan akhir.bin');
  expect(sha256(readFileSync(await saved.path()))).toBe(sha256(testFile(shot.bytes, shot.seed)));
});

test('progress survives a closed page', async () => {
  // The film is too short for the whole file, so the first visit cannot finish.
  const shot = plan({ name: 'besar.bin', bytes: 1_500_000, seconds: 3 });
  await film(shot);
  browser = await launch(shot.path);
  const context = await browser.newContext({ locale: 'id-ID' });
  const first = await context.newPage();
  await first.goto(`${SITE}#receive`);
  await first.getByRole('button', { name: 'Buka kamera' }).click();
  await expect(first.getByRole('progressbar')).toBeVisible({ timeout: 30_000 });
  await expect(async () => {
    expect(Number(await first.getByRole('progressbar').getAttribute('aria-valuenow'))).toBeGreaterThan(8);
  }).toPass({ timeout: 30_000 });
  // Leaving the page is all the warning there is.
  await first.waitForTimeout(2500);
  await first.close();

  const second = await context.newPage();
  await second.goto(`${SITE}#receive`);
  await expect(second.getByRole('heading', { name: 'Belum selesai' })).toBeVisible();
  await expect(second.getByText('besar.bin')).toBeVisible();
  await second.getByRole('button', { name: 'Buka kamera' }).click();
  await expect(second.getByText(/Lanjut dari \d+% yang sudah tersimpan/)).toBeVisible({ timeout: 30_000 });
});

test('the sending page shows codes that rebuild the file, also after a speed change', async () => {
  const file = testFile(40_000, 21);
  browser = await launch();
  const page = await browser.newPage({ locale: 'id-ID' });
  await page.goto(`${SITE}#send`);
  await page.locator('input[type=file]').setInputFiles({
    name: 'foto.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.from(file),
  });
  const speed = page.getByRole('slider');
  await expect(speed).toBeVisible();

  const [codec, scanner] = await Promise.all([loadCodec(), loadScanner()]);
  let assembler: Assembler | undefined;
  let rebuilt: Uint8Array<ArrayBuffer> | null = null;
  for (let shot = 0; !rebuilt && shot < 200; shot++) {
    if (shot === 4) await speed.fill('5');
    const { width, height, pixels } = await page.locator('canvas').evaluate((canvas: HTMLCanvasElement) => {
      const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
      return { width: canvas.width, height: canvas.height, pixels: Array.from(data.filter((_, i) => i % 4 === 0)) };
    });
    const rgba = Uint8ClampedArray.from({ length: pixels.length * 4 }, (_, i) => pixels[i >> 2]);
    for (const { bytes } of scanner.scan(toPicture(rgba, width, height, 3), width * 3, height * 3)) {
      const packet = codec.openPacket(bytes)!;
      assembler ??= new Assembler(packet.transferId, packet.length);
      assembler.add(packet.esi, packet.symbols);
    }
    if (assembler?.ready) rebuilt = assembler.rebuild(codec);
  }
  const result = await unpackContainer(rebuilt!);
  if (typeof result === 'string') throw new Error(result);
  expect(result.info).toEqual({ name: 'foto.jpg', type: 'image/jpeg', size: file.length });
  expect(sha256(result.file)).toBe(sha256(file));
});

test('files over 10 MB are refused with the reason', async () => {
  browser = await launch();
  const page = await browser.newPage({ locale: 'id-ID' });
  await page.goto(`${SITE}#send`);
  await page.locator('input[type=file]').setInputFiles({
    name: 'besar.zip',
    mimeType: 'application/zip',
    buffer: Buffer.alloc(10 * 1024 * 1024 + 1),
  });
  await expect(page.getByRole('alert')).toContainText('Batasnya 10 MB');
});

test('the page works without internet and has no way to upload', async () => {
  browser = await launch();
  const context = await browser.newContext({ locale: 'id-ID' });
  const page = await context.newPage();
  await page.goto(SITE);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await context.setOffline(true);
  await page.reload();
  await page.getByRole('link', { name: /^Kirim/ }).click();
  await page.locator('input[type=file]').setInputFiles({
    name: 'a.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('halo'),
  });
  await expect(page.locator('canvas')).toBeVisible();

  await context.setOffline(false);
  const blocked = page.waitForEvent('console', (message) => /Content Security Policy/.test(message.text()));
  await page.evaluate(() => fetch('https://example.com/', { method: 'POST', body: 'x' }).catch(() => {}));
  await blocked;
});
