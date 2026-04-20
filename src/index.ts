#!/usr/bin/env node
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, Tool } from '@modelcontextprotocol/sdk/types.js';
import { chromium, Browser, BrowserContext, Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

const SCREENSHOT_DIR = process.env.SCREENSHOT_DIR || path.join(os.tmpdir(), 'mcp-ui-qa-screenshots');
if (!fs.existsSync(SCREENSHOT_DIR)) fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

let browser: Browser | null = null;
let context: BrowserContext | null = null;
let page: Page | null = null;

async function ensureBrowser(): Promise<Page> {
  if (!browser || !browser.isConnected()) {
    const launchOptions: Parameters<typeof chromium.launch>[0] = {
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--ignore-certificate-errors'],
    };
    if (process.env.CHROME_PATH) launchOptions.executablePath = process.env.CHROME_PATH;
    browser = await chromium.launch(launchOptions);
    context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    page = await context.newPage();
  }
  if (!page) page = await context!.newPage();
  return page;
}

const tools: Tool[] = [
  { name: 'ui_navigate', description: 'Navigate to a URL.', inputSchema: { type: 'object', properties: { url: { type: 'string' }, wait_until: { type: 'string', enum: ['load', 'domcontentloaded', 'networkidle'] } }, required: ['url'] } },
  { name: 'ui_screenshot', description: 'Take a screenshot of page or element.', inputSchema: { type: 'object', properties: { name: { type: 'string' }, selector: { type: 'string' }, full_page: { type: 'boolean' } }, required: ['name'] } },
  { name: 'ui_click', description: 'Click by CSS selector or text.', inputSchema: { type: 'object', properties: { selector: { type: 'string' }, wait_for_navigation: { type: 'boolean' } }, required: ['selector'] } },
  { name: 'ui_type', description: 'Type text into an input.', inputSchema: { type: 'object', properties: { selector: { type: 'string' }, text: { type: 'string' }, clear: { type: 'boolean' }, press_enter: { type: 'boolean' } }, required: ['selector', 'text'] } },
  { name: 'ui_extract_text', description: 'Extract text from page/element.', inputSchema: { type: 'object', properties: { selector: { type: 'string' }, max_length: { type: 'number' } } } },
  { name: 'ui_extract_dom', description: 'Extract HTML from page/element.', inputSchema: { type: 'object', properties: { selector: { type: 'string' }, outer_html: { type: 'boolean' }, max_length: { type: 'number' } } } },
  { name: 'ui_compare_screenshots', description: 'Visual diff between two screenshots.', inputSchema: { type: 'object', properties: { screenshot1: { type: 'string' }, screenshot2: { type: 'string' }, diff_name: { type: 'string' }, threshold: { type: 'number' } }, required: ['screenshot1', 'screenshot2'] } },
  { name: 'ui_wait', description: 'Wait for element state or timeout.', inputSchema: { type: 'object', properties: { selector: { type: 'string' }, state: { type: 'string', enum: ['visible', 'hidden', 'attached', 'detached'] }, timeout: { type: 'number' } } } },
  { name: 'ui_get_elements', description: 'List elements matching a selector.', inputSchema: { type: 'object', properties: { selector: { type: 'string' }, max_elements: { type: 'number' } }, required: ['selector'] } },
  { name: 'ui_execute_script', description: 'Run JavaScript in page context.', inputSchema: { type: 'object', properties: { script: { type: 'string' } }, required: ['script'] } },
  { name: 'ui_set_viewport', description: 'Set viewport size (mobile/tablet/desktop or custom).', inputSchema: { type: 'object', properties: { width: { type: 'number' }, height: { type: 'number' }, device: { type: 'string', enum: ['desktop', 'tablet', 'mobile'] } } } },
  { name: 'ui_clear_session', description: 'Clear browser session.', inputSchema: { type: 'object', properties: {} } },
  { name: 'ui_list_screenshots', description: 'List saved screenshots.', inputSchema: { type: 'object', properties: {} } },
];

async function handleTool(name: string, args: Record<string, unknown>): Promise<string> {
  try {
    switch (name) {
      case 'ui_navigate': {
        const p = await ensureBrowser();
        await p.goto(args.url as string, { waitUntil: (args.wait_until as any) || 'domcontentloaded', timeout: 30000 });
        return JSON.stringify({ success: true, url: p.url(), title: await p.title() });
      }
      case 'ui_screenshot': {
        const p = await ensureBrowser();
        const filename = `${args.name}.png`;
        const filepath = path.join(SCREENSHOT_DIR, filename);
        if (args.selector) await p.locator(args.selector as string).first().screenshot({ path: filepath });
        else await p.screenshot({ path: filepath, fullPage: !!args.full_page });
        return JSON.stringify({ success: true, filename, path: filepath, url: p.url() });
      }
      case 'ui_click': {
        const p = await ensureBrowser();
        const sel = args.selector as string;
        const isCss = /[\[\]#\.>:~+\s]/.test(sel);
        const clicker = isCss ? p.locator(sel).first() : p.getByText(sel, { exact: false }).first();
        if (args.wait_for_navigation) {
          const nav = p.waitForNavigation({ timeout: 10000 }).catch(() => null);
          await clicker.click({ timeout: 10000 });
          await nav;
        } else {
          await clicker.click({ timeout: 10000 });
        }
        return JSON.stringify({ success: true, url: p.url() });
      }
      case 'ui_type': {
        const p = await ensureBrowser();
        const loc = p.locator(args.selector as string).first();
        if (args.clear !== false) await loc.fill('');
        await loc.fill(args.text as string);
        if (args.press_enter) { await p.keyboard.press('Enter'); await p.waitForLoadState('domcontentloaded').catch(() => {}); }
        return JSON.stringify({ success: true, url: p.url() });
      }
      case 'ui_extract_text': {
        const p = await ensureBrowser();
        const max = (args.max_length as number) || 5000;
        const text = await p.evaluate((sel: string | undefined) => { const el = sel ? document.querySelector(sel) : document.body; return el?.textContent || ''; }, args.selector as string | undefined);
        return JSON.stringify({ success: true, text: text.slice(0, max), truncated: text.length > max, url: p.url() });
      }
      case 'ui_extract_dom': {
        const p = await ensureBrowser();
        const max = (args.max_length as number) || 10000;
        const html = await p.evaluate(({ sel, outer }: { sel?: string; outer: boolean }) => { const el = sel ? document.querySelector(sel) : document.body; if (!el) return ''; return outer ? el.outerHTML : el.innerHTML; }, { sel: args.selector as string | undefined, outer: args.outer_html !== false });
        return JSON.stringify({ success: true, html: html.slice(0, max), truncated: html.length > max, url: p.url() });
      }
      case 'ui_compare_screenshots': {
        const PNG = (await import('pngjs')).PNG;
        const pixelmatch = (await import('pixelmatch')).default;
        const f1 = path.join(SCREENSHOT_DIR, args.screenshot1 as string);
        const f2 = path.join(SCREENSHOT_DIR, args.screenshot2 as string);
        if (!fs.existsSync(f1)) return JSON.stringify({ success: false, error: `Not found: ${args.screenshot1}` });
        if (!fs.existsSync(f2)) return JSON.stringify({ success: false, error: `Not found: ${args.screenshot2}` });
        const i1 = PNG.sync.read(fs.readFileSync(f1));
        const i2 = PNG.sync.read(fs.readFileSync(f2));
        if (i1.width !== i2.width || i1.height !== i2.height) return JSON.stringify({ success: false, error: 'Different dimensions' });
        const diff = new PNG({ width: i1.width, height: i1.height });
        const mismatch = pixelmatch(i1.data, i2.data, diff.data, i1.width, i1.height, { threshold: (args.threshold as number) || 0.1 });
        const total = i1.width * i1.height;
        let diffPath: string | undefined;
        if (args.diff_name) { diffPath = path.join(SCREENSHOT_DIR, `${args.diff_name}.png`); fs.writeFileSync(diffPath, PNG.sync.write(diff)); }
        return JSON.stringify({ success: true, mismatchedPixels: mismatch, totalPixels: total, diffPercent: ((mismatch / total) * 100).toFixed(2), identical: mismatch === 0, diffImage: diffPath });
      }
      case 'ui_wait': {
        const p = await ensureBrowser();
        if (args.selector) await p.locator(args.selector as string).first().waitFor({ state: (args.state as any) || 'visible', timeout: (args.timeout as number) || 30000 });
        else await p.waitForTimeout((args.timeout as number) || 30000);
        return JSON.stringify({ success: true, url: p.url() });
      }
      case 'ui_get_elements': {
        const p = await ensureBrowser();
        const max = (args.max_elements as number) || 50;
        const elements = await p.evaluate(({ sel, m }: { sel: string; m: number }) => Array.from(document.querySelectorAll(sel)).slice(0, m).map((el, i) => ({ index: i, tag: el.tagName.toLowerCase(), text: el.textContent?.trim().slice(0, 200) || '', id: el.id || undefined, className: el.className || undefined, href: (el as HTMLAnchorElement).href || undefined, type: (el as HTMLInputElement).type || undefined, value: (el as HTMLInputElement).value || undefined })), { sel: args.selector as string, m: max });
        return JSON.stringify({ success: true, count: elements.length, elements, url: p.url() });
      }
      case 'ui_execute_script': {
        const p = await ensureBrowser();
        const result = await p.evaluate(args.script as string);
        return JSON.stringify({ success: true, result, url: p.url() });
      }
      case 'ui_set_viewport': {
        const dev = args.device as string | undefined;
        let w = args.width as number | undefined, h = args.height as number | undefined;
        if (dev === 'mobile') { w = 375; h = 667; } else if (dev === 'tablet') { w = 768; h = 1024; } else if (dev === 'desktop') { w = 1280; h = 720; }
        if (!w || !h) return JSON.stringify({ success: false, error: 'Need width/height or device' });
        const p = await ensureBrowser();
        await p.setViewportSize({ width: w, height: h });
        return JSON.stringify({ success: true, viewport: { width: w, height: h }, url: p.url() });
      }
      case 'ui_clear_session': {
        if (browser) { await browser.close(); browser = null; context = null; page = null; }
        return JSON.stringify({ success: true });
      }
      case 'ui_list_screenshots': {
        const files = fs.readdirSync(SCREENSHOT_DIR).filter(f => f.endsWith('.png'));
        return JSON.stringify({ success: true, directory: SCREENSHOT_DIR, screenshots: files, count: files.length });
      }
      default: return JSON.stringify({ error: `Unknown tool: ${name}` });
    }
  } catch (err) {
    return JSON.stringify({ success: false, error: String(err) });
  }
}

const server = new Server({ name: 'mcp-ui-qa', version: '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
server.setRequestHandler(CallToolRequestSchema, async (req) => ({ content: [{ type: 'text', text: await handleTool(req.params.name, req.params.arguments || {}) }] }));

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('MCP UI QA Server running on stdio');
}
main().catch(err => { console.error('Fatal:', err); process.exit(1); });
