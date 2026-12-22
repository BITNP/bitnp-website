import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";

interface CdpResponse {
  id?: number;
  result?: Record<string, unknown>;
  error?: { message?: string };
}

interface ViewportCase {
  name: string;
  width: number;
  height: number;
  mobile: boolean;
  deviceScaleFactor: number;
}

interface OverflowingBox {
  tag: string;
  className: string;
  left: number;
  right: number;
  width: number;
  position: string;
  pseudo: string | null;
}

interface LayoutReport {
  innerWidth: number;
  innerHeight: number;
  clientWidth: number;
  scrollWidth: number;
  bodyScrollWidth: number;
  scrollXAfterAttempt: number;
  horizontalOverflowPx: number;
  offenders: OverflowingBox[];
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const parseArgs = (): { url: string; json: boolean } => {
  const args = process.argv.slice(2);
  let url = "http://127.0.0.1:4173/";
  let json = false;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--url" && args[index + 1]) url = args[index + 1]!;
    if (args[index] === "--json") json = true;
  }
  return { url, json };
};

const findChrome = (): string => {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ].filter((value): value is string => Boolean(value));
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error("Chrome/Edge executable not found; set CHROME_PATH.");
  return found;
};

const findFreePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 9333;
      server.close(() => resolve(port));
    });
  });

const waitForJson = async <T>(url: string, timeoutMs = 15000): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return (await response.json()) as T;
    } catch {}
    await sleep(120);
  }
  throw new Error(`Timed out waiting for ${url}`);
};

class CdpClient {
  private readonly socket: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (reason: Error) => void }>();

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as CdpResponse;
      if (typeof message.id !== "number") return;
      const call = this.pending.get(message.id);
      if (!call) return;
      this.pending.delete(message.id);
      if (message.error) call.reject(new Error(message.error.message ?? "CDP error"));
      else call.resolve(message.result ?? {});
    });
  }

  static async connect(url: string): Promise<CdpClient> {
    const socket = new WebSocket(url);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new Error("CDP websocket failed")), { once: true });
    });
    return new CdpClient(socket);
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close(): void {
    this.socket.close();
  }
}

const viewportCases: readonly ViewportCase[] = [
  { name: "desktop-1440", width: 1440, height: 900, mobile: false, deviceScaleFactor: 1 },
  { name: "tablet-768", width: 768, height: 1024, mobile: false, deviceScaleFactor: 1 },
  { name: "mobile-390", width: 390, height: 844, mobile: true, deviceScaleFactor: 2 },
  { name: "mobile-360", width: 360, height: 740, mobile: true, deviceScaleFactor: 2 },
];

const { url, json } = parseArgs();
const chrome = spawn(
  findChrome(),
  [
    "--headless=new",
    `--remote-debugging-port=${await findFreePort()}`,
    `--user-data-dir=${mkdtempSync(join(tmpdir(), "bitnp-layout-"))}`,
    "--enable-gpu",
    "--use-angle=d3d11",
    "--ignore-gpu-blocklist",
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank",
  ],
  { stdio: "ignore" },
);
const portMatch = chrome.spawnargs.find((arg) => arg.startsWith("--remote-debugging-port="));
const port = portMatch ? portMatch.split("=")[1] : "";
const profileArg = chrome.spawnargs.find((arg) => arg.startsWith("--user-data-dir="));
const profileDir = profileArg ? profileArg.slice("--user-data-dir=".length) : "";
let cdp: CdpClient | null = null;
let failed = false;

try {
  const targets = await waitForJson<Array<{ type: string; url: string; webSocketDebuggerUrl: string }>>(
    `http://127.0.0.1:${port}/json/list`,
  );
  const pageTarget = targets.find((target) => target.type === "page");
  if (!pageTarget) throw new Error("No page target exposed by Chrome.");
  cdp = await CdpClient.connect(pageTarget.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");

  const evaluate = async <T>(expression: string): Promise<T> => {
    const result = await cdp!.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    const details = result.result as { value?: T } | undefined;
    return details?.value as T;
  };

  for (const viewport of viewportCases) {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: viewport.deviceScaleFactor,
      mobile: viewport.mobile,
    });
    await cdp.send("Page.navigate", { url });
    const deadline = Date.now() + 20000;
    let ready = false;
    while (Date.now() < deadline) {
      ready = await evaluate<boolean>(
        `Boolean(document.querySelector(".index-page") && document.querySelector(".hero-slogan"))`,
      ).catch(() => false);
      if (ready) break;
      await sleep(150);
    }
    if (!ready) throw new Error(`Page did not become ready for ${viewport.name}`);
    await evaluate("document.fonts?.ready ?? true");
    await sleep(350);
    const report = await evaluate<LayoutReport>(`(() => {
      const viewportWidth = window.innerWidth;
      window.scrollTo(9999, 0);
      const scrollXAfterAttempt = window.scrollX;
      window.scrollTo(0, 0);
      const pseudoOffenders = [];
      for (const element of document.querySelectorAll("body *")) {
        const style = getComputedStyle(element);
        if (style.display === "none" || style.visibility === "hidden") continue;
        for (const pseudo of ["::before", "::after"]) {
          const pseudoStyle = getComputedStyle(element, pseudo);
          if (pseudoStyle.content === "none" || pseudoStyle.content === "normal") continue;
          const left = parseFloat(pseudoStyle.left);
          const right = parseFloat(pseudoStyle.right);
          const elementRect = element.getBoundingClientRect();
          if (Number.isFinite(left) && left < -0.5) {
            pseudoOffenders.push({ tag: element.tagName.toLowerCase(), className: String(element.className), left: elementRect.left + left, right: elementRect.right, width: elementRect.width, position: style.position, pseudo });
          }
        }
      }
      const offenders = [];
      for (const element of document.querySelectorAll("body *")) {
        const rect = element.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const style = getComputedStyle(element);
        if (style.visibility === "hidden" || style.position === "fixed") continue;
        if (rect.right > viewportWidth + 0.5 || rect.left < -0.5) {
          offenders.push({ tag: element.tagName.toLowerCase(), className: String(element.className), left: Math.round(rect.left * 10) / 10, right: Math.round(rect.right * 10) / 10, width: Math.round(rect.width * 10) / 10, position: style.position, pseudo: null });
        }
      }
      const visibleOffenders = offenders
        .filter((item) => !item.className.includes("sr-only"))
        .sort((a, b) => Math.max(b.right - viewportWidth, -b.left) - Math.max(a.right - viewportWidth, -a.left))
        .slice(0, 8);
      const seenPseudo = new Set();
      for (const item of pseudoOffenders) {
        const key = item.tag + "." + item.className + item.pseudo;
        if (!seenPseudo.has(key)) {
          seenPseudo.add(key);
          visibleOffenders.push(item);
        }
      }
      const root = document.documentElement;
      return {
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        clientWidth: root.clientWidth,
        scrollWidth: root.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        scrollXAfterAttempt,
        horizontalOverflowPx: Math.max(root.scrollWidth, document.body.scrollWidth) - root.clientWidth,
        offenders: visibleOffenders,
      };
    })()`);
    const ok = report.horizontalOverflowPx <= 0 && report.scrollXAfterAttempt === 0;
    if (!ok) failed = true;
    if (json) {
      console.log(JSON.stringify({ viewport: viewport.name, ok, ...report }, null, 2));
    } else {
      console.log(`${ok ? "PASS" : "FAIL"} ${viewport.name} (${viewport.width}x${viewport.height}): innerWidth=${report.innerWidth} clientWidth=${report.clientWidth} scrollWidth=${report.scrollWidth} bodyScrollWidth=${report.bodyScrollWidth} scrollX=${report.scrollXAfterAttempt} overflow=${report.horizontalOverflowPx}px`);
      for (const offender of report.offenders) {
        console.log(`  - ${offender.tag}.${offender.className}${offender.pseudo ?? ""} [${offender.left}, ${offender.right}] width=${offender.width} pos=${offender.position}`);
      }
    }
  }
} finally {
  cdp?.close();
  chrome.kill();
  try {
    if (process.platform === "win32" && chrome.pid) execFileSync("taskkill", ["/PID", String(chrome.pid), "/T", "/F"], { stdio: "ignore" });
  } catch {}
  await sleep(250);
  if (profileDir) {
    try { rmSync(profileDir, { recursive: true, force: true }); } catch {}
  }
}

if (failed) process.exitCode = 1;
