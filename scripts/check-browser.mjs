#!/usr/bin/env node
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require(resolve('packages/browser/node_modules/playwright'));

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.setContent('<h1>Browser OK</h1>');
const text = await page.textContent('h1');
await browser.close();
if (text !== 'Browser OK') throw new Error('Browser check failed');
console.log('check:browser passed.');
