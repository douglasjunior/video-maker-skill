/** Photographs local HTML pages with the render browser. Used by the thumbnails and by the contact sheets. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';
import {findBrowser} from './vision';

export type PageImage = {
  /** HTML file; relative images and fonts resolve from its folder */
  page: string;
  /** .png or .jpg */
  output: string;
  width: number;
  /** omitted: as tall as the content */
  height?: number;
  /** pixels per CSS pixel */
  scale?: number;
};

export async function photographPages(images: PageImage[], browserPath?: string): Promise<void> {
  const browser = await chromium.launch({executablePath: findBrowser(browserPath), headless: true});
  try {
    for (const {page: file, output, width, height, scale = 1} of images) {
      const context = await browser.newContext({viewport: {width, height: height ?? 100}, deviceScaleFactor: scale, offline: true});
      const page = await context.newPage();
      await page.goto(pathToFileURL(path.resolve(file)).href, {waitUntil: 'load'});
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const broken = await page.evaluate(() => [...document.images].filter((i) => !i.naturalWidth).map((i) => i.src));
      if (broken.length) throw new Error(`${path.basename(file)}: image not found: ${broken.join(', ')}`);
      fs.mkdirSync(path.dirname(output), {recursive: true});
      const jpeg = /\.jpe?g$/i.test(output);
      await page.screenshot({path: output, fullPage: height === undefined, type: jpeg ? 'jpeg' : 'png', ...(jpeg && {quality: 88})});
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

export const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[c]!);
