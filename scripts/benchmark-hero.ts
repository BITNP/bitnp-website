import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";

interface CdpResponse {
  id?: number;
  result?: Record<string, unknown>;
  error?: { message: string };
  method?: string;
  params?: Record<string, unknown>;
}

interface PendingCall {
  resolve: (value: Record<string, unknown>) => void;
  reject: (reason: Error) => void;
}

class CdpClient {
  private readonly socket: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, PendingCall>();
  private readonly listeners = new Map<string, Array<(params: Record<string, unknown>) => void>>();

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as CdpResponse;
      if (typeof message.id === "number") {
        const call = this.pending.get(message.id);
        if (!call) return;
        this.pending.delete(message.id);
        if (message.error) call.reject(new Error(message.error.message));
        else call.resolve(message.result ?? {});
        return;
      }
      if (message.method) {
        const handlers = this.listeners.get(message.method);
        if (handlers) for (const handler of handlers) handler(message.params ?? {});
      }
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

interface PhaseResult {
  name: string;
  startMs: number;
  endMs: number;
  frames: number;
  avgFps: number;
  avgFrameMs: number;
  p95Ms: number;
  maxMs: number;
  over16_7: number;
  over33_3: number;
  mainThreadPct: number;
  scriptPct: number;
  cpuCores: number;
  cpuPct: number;
  gpuPct: number;
  gpuPeakPct: number;
  memoryMb: number;
  hotspots?: Array<{ fn: string; ms: number; pct: number }>;
}

interface PerformanceMetrics {
  [key: string]: number;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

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
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return (await response.json()) as T;
    } catch (error) {
      lastError = error;
    }
    await sleep(150);
  }
  throw new Error(`Timed out waiting for ${url}: ${String(lastError)}`);
};

const parseArgs = (): { url: string; out: string | null; vsync: boolean; profile: boolean } => {
  const args = process.argv.slice(2);
  let url = "http://127.0.0.1:4173/";
  let out: string | null = null;
  let vsync = false;
  let profile = false;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--url" && args[index + 1]) url = args[index + 1]!;
    if (args[index] === "--out" && args[index + 1]) out = args[index + 1]!;
    if (args[index] === "--vsync") vsync = true;
    if (args[index] === "--profile") profile = true;
  }
  return { url, out, vsync, profile };
};

const readCsvStdout = (stream: NodeJS.ReadableStream, onLine: (parts: string[]) => void): void => {
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const parts = line.trim().split(",");
      if (parts.length > 0) onLine(parts);
    }
  });
};

const chromePath = findChrome();
const { url, out, vsync, profile: profileEnabled } = parseArgs();
const port = await findFreePort();
const profileDir = mkdtempSync(join(tmpdir(), "hero-bench-"));
const chromeArgs = [
  "--headless=new",
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${profileDir}`,
  "--window-size=1440,900",
  "--force-device-scale-factor=1",
  "--enable-gpu",
  "--use-angle=d3d11",
  "--ignore-gpu-blocklist",
  "--disable-background-timer-throttling",
  "--disable-renderer-backgrounding",
  "--disable-backgrounding-occluded-windows",
  "--no-first-run",
  "--no-default-browser-check",
];
if (!vsync) chromeArgs.push("--disable-frame-rate-limit", "--disable-gpu-vsync");
chromeArgs.push("about:blank");
const chrome = spawn(chromePath, chromeArgs, { stdio: "ignore" });
if (!chrome.pid) throw new Error("Failed to launch Chrome.");
const chromePid = chrome.pid;

const cpuSampler = spawn(
  "pwsh",
  [
    "-NoProfile",
    "-Command",
    `
$rootPid = ${chromePid}
$deadline = (Get-Date).AddSeconds(120)
$ids = [System.Collections.Generic.HashSet[int]]::new()
[void]$ids.Add($rootPid)
$lastTree = [datetime]::MinValue
while ((Get-Date) -lt $deadline) {
  $now = Get-Date
  if (($now - $lastTree).TotalSeconds -ge 2) {
    $treeAll = @(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" -ErrorAction SilentlyContinue)
    $ids = [System.Collections.Generic.HashSet[int]]::new()
    [void]$ids.Add($rootPid)
    $changed = $true
    while ($changed) {
      $changed = $false
      foreach ($p in $treeAll) {
        if ($ids.Contains([int]$p.ParentProcessId) -and $ids.Add([int]$p.ProcessId)) { $changed = $true }
      }
    }
    $lastTree = $now
  }
  $ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $procs = @(Get-Process -Id @($ids) -ErrorAction SilentlyContinue)
  $cpu = 0.0
  $mem = 0.0
  foreach ($p in $procs) {
    try { $cpu += $p.TotalProcessorTime.TotalSeconds; $mem += $p.WorkingSet64 } catch {}
  }
  Write-Output ("{0},{1:F3},{2:F0}" -f $ts, $cpu, ($mem / 1MB))
  Start-Sleep -Milliseconds 80
}
`,
  ],
  { stdio: ["ignore", "pipe", "ignore"] },
);

const gpuSampler = spawn(
  "pwsh",
  [
    "-NoProfile",
    "-Command",
    `
$rootPid = ${chromePid}
$lastTree = [datetime]::MinValue
Get-Counter '\\GPU Engine(*)\\Utilization Percentage' -SampleInterval 1 -MaxSamples 120 -ErrorAction SilentlyContinue | ForEach-Object {
  $now = Get-Date
  if (($now - $lastTree).TotalSeconds -ge 4) {
    $treeAll = @(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" -ErrorAction SilentlyContinue)
    $ids = [System.Collections.Generic.HashSet[int]]::new()
    [void]$ids.Add($rootPid)
    $changed = $true
    while ($changed) {
      $changed = $false
      foreach ($p in $treeAll) {
        if ($ids.Contains([int]$p.ParentProcessId) -and $ids.Add([int]$p.ProcessId)) { $changed = $true }
      }
    }
    $lastTree = $now
  } else {
    $ids = $ids
  }
  $ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $gpu = 0.0
  foreach ($s in $_.CounterSamples) {
    if ($s.InstanceName -match '^pid_(\\d+)_' -and $ids.Contains([int]$Matches[1]) -and $s.InstanceName -match 'engtype_3D') {
      $gpu += $s.CookedValue
    }
  }
  Write-Output ("{0},{1:F2}" -f $ts, $gpu)
}
`,
  ],
  { stdio: ["ignore", "pipe", "ignore"] },
);

const cpuSamples: Array<{ ts: number; cpuSeconds: number; memoryMb: number }> = [];
const gpuSamples: Array<{ ts: number; gpuPct: number }> = [];
readCsvStdout(cpuSampler.stdout, (parts) => {
  if (parts.length !== 3) return;
  const sample = { ts: Number(parts[0]), cpuSeconds: Number(parts[1]), memoryMb: Number(parts[2]) };
  if (Object.values(sample).every(Number.isFinite)) cpuSamples.push(sample);
});
readCsvStdout(gpuSampler.stdout, (parts) => {
  if (parts.length !== 2) return;
  const sample = { ts: Number(parts[0]), gpuPct: Number(parts[1]) };
  if (Object.values(sample).every(Number.isFinite)) gpuSamples.push(sample);
});

let cdp: CdpClient | null = null;

try {
  const targets = await waitForJson<Array<{ type: string; webSocketDebuggerUrl: string }>>(
    `http://127.0.0.1:${port}/json/list`,
  );
  const pageTarget = targets.find((target) => target.type === "page");
  if (!pageTarget) throw new Error("No page target exposed by Chrome.");

  cdp = await CdpClient.connect(pageTarget.webSocketDebuggerUrl);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Performance.enable");
  if (profileEnabled) await cdp.send("Profiler.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send("Page.navigate", { url });

  const evaluate = async <T>(expression: string): Promise<T> => {
    const result = await cdp!.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    const details = result.result as { value?: T; description?: string } | undefined;
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return details?.value as T;
  };

  const deadline = Date.now() + 20000;
  let ready = false;
  while (Date.now() < deadline) {
    ready = await evaluate<boolean>(
      `(() => {
        const canvas = document.querySelector(".hero-fluid-canvas");
        const poster = document.querySelector(".hero-slogan--poster");
        return Boolean(canvas && canvas.width > 1 && poster && poster.classList.contains("hero-slogan--hidden"));
      })()`,
    );
    if (ready) break;
    await sleep(200);
  }
  if (!ready) throw new Error("Hero fluid engine did not become ready.");

  const gpuInfo = await evaluate<Record<string, unknown>>(`(() => {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2") || canvas.getContext("webgl");
    if (!gl) return { webgl: false };
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    return {
      webgl: true,
      vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
      renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
    };
  })()`);

  await evaluate(`(() => {
    window.__heroBenchTimes = [];
    window.__heroBenchActive = false;
    const tick = (time) => {
      if (window.__heroBenchActive) window.__heroBenchTimes.push(time);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return true;
  })()`);
  await sleep(1200);

  const readMetrics = async (): Promise<PerformanceMetrics> => {
    const response = await cdp!.send("Performance.getMetrics");
    const metrics = (response.metrics ?? []) as Array<{ name: string; value: number }>;
    const map: PerformanceMetrics = {};
    for (const metric of metrics) map[metric.name] = metric.value;
    return map;
  };

  const measure = async (name: string, durationMs: number, action?: () => Promise<void>): Promise<PhaseResult> => {
    const startMs = Date.now();
    const before = await readMetrics();
    if (profileEnabled) await cdp!.send("Profiler.start");
    await evaluate("window.__heroBenchTimes = []; window.__heroBenchActive = true; true");
    const stop = sleep(durationMs);
    const actionPromise = action ? action() : Promise.resolve();
    await Promise.all([stop, actionPromise]);
    await evaluate("window.__heroBenchActive = false; true");
    const times = await evaluate<number[]>("window.__heroBenchTimes.slice()");
    const after = await readMetrics();
    const endMs = Date.now();
    let hotspots: Array<{ fn: string; ms: number; pct: number }> | undefined;
    if (profileEnabled) {
      const stopped = (await cdp!.send("Profiler.stop")) as {
        profile?: {
          nodes: Array<{ id: number; callFrame: { functionName: string; url: string; lineNumber: number } }>;
          samples?: number[];
          timeDeltas?: number[];
        };
      };
      const cpuProfile = stopped.profile;
      if (cpuProfile?.samples && cpuProfile.timeDeltas) {
        const nodeNames = new Map<number, string>();
        for (const node of cpuProfile.nodes) {
          const fn = node.callFrame.functionName || "(anonymous)";
          const suffix = node.callFrame.url.includes("assets/") ? ":" + node.callFrame.lineNumber : "";
          nodeNames.set(node.id, fn + suffix);
        }
        const totals = new Map<string, number>();
        let totalMicros = 0;
        for (let index = 0; index < cpuProfile.samples.length; index += 1) {
          const micros = Math.max(0, cpuProfile.timeDeltas[index] ?? 0);
          const key = nodeNames.get(cpuProfile.samples[index]!) ?? "(unknown)";
          totals.set(key, (totals.get(key) ?? 0) + micros);
          totalMicros += micros;
        }
        hotspots = [...totals.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 18)
          .map(([fn, micros]) => ({ fn, ms: micros / 1000, pct: totalMicros > 0 ? (micros / totalMicros) * 100 : 0 }));
      }
    }

    const intervals: number[] = [];
    for (let index = 1; index < times.length; index += 1) {
      intervals.push(times[index]! - times[index - 1]!);
    }
    const sorted = [...intervals].sort((a, b) => a - b);
    const elapsedSeconds = times.length > 1 ? (times[times.length - 1]! - times[0]!) / 1000 : 0;
    const avgFrameMs = intervals.length > 0 ? intervals.reduce((sum, value) => sum + value, 0) / intervals.length : 0;
    const p95Ms = sorted.length > 0 ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]! : 0;
    const maxMs = sorted.length > 0 ? sorted[sorted.length - 1]! : 0;
    const over16_7 = intervals.filter((value) => value > 16.7).length;
    const over33_3 = intervals.filter((value) => value > 33.3).length;
    const wallSeconds = Math.max(0.001, (endMs - startMs) / 1000);
    const taskDelta = (after.TaskDuration ?? 0) - (before.TaskDuration ?? 0);
    const scriptDelta = (after.ScriptDuration ?? 0) - (before.ScriptDuration ?? 0);

    const phaseCpu = cpuSamples.filter((sample) => sample.ts >= startMs - 150 && sample.ts <= endMs + 150);
    const cpuDelta = phaseCpu.length > 1 && phaseCpu[phaseCpu.length - 1]!.cpuSeconds >= phaseCpu[0]!.cpuSeconds
      ? phaseCpu[phaseCpu.length - 1]!.cpuSeconds - phaseCpu[0]!.cpuSeconds
      : 0;
    const cpuSpan = phaseCpu.length > 1 ? (phaseCpu[phaseCpu.length - 1]!.ts - phaseCpu[0]!.ts) / 1000 : 0;
    const cpuCores = cpuSpan > 0 ? cpuDelta / cpuSpan : 0;
    const logicalCpus = navigator.hardwareConcurrency || 1;
    const cpuPct = (cpuCores / logicalCpus) * 100;
    const memoryMb = phaseCpu.length > 0 ? phaseCpu[phaseCpu.length - 1]!.memoryMb : 0;

    const phaseGpu = gpuSamples.filter((sample) => sample.ts >= startMs - 100 && sample.ts <= endMs + 100 && sample.gpuPct >= 0);
    const gpuPct = phaseGpu.length > 0 ? phaseGpu.reduce((sum, sample) => sum + sample.gpuPct, 0) / phaseGpu.length : 0;
    const gpuPeakPct = phaseGpu.length > 0 ? Math.max(...phaseGpu.map((sample) => sample.gpuPct)) : 0;

    return {
      name,
      startMs,
      endMs,
      frames: intervals.length + 1,
      avgFps: elapsedSeconds > 0 ? (times.length - 1) / elapsedSeconds : 0,
      avgFrameMs,
      p95Ms,
      maxMs,
      over16_7,
      over33_3,
      mainThreadPct: (taskDelta / wallSeconds) * 100,
      scriptPct: (scriptDelta / wallSeconds) * 100,
      cpuCores,
      cpuPct,
      gpuPct,
      gpuPeakPct,
      memoryMb,
      ...(hotspots ? { hotspots } : {}),
    };
  };

  const movePointer = async (durationMs: number, path: (timeSeconds: number) => { x: number; y: number }): Promise<void> => {
    const start = performance.now();
    while (performance.now() - start < durationMs) {
      const elapsed = (performance.now() - start) / 1000;
      const point = path(elapsed);
      await cdp!.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: point.x,
        y: point.y,
        button: "none",
        buttons: 0,
      });
      await sleep(8);
    }
  };

  const results: PhaseResult[] = [];
  results.push(await measure("首屏静止", 3000));
  results.push(
    await measure("首屏鼠标持续搅动", 3000, () =>
      movePointer(3000, (t) => ({
        x: 720 + Math.sin(t * 2.7) * 330,
        y: 450 + Math.sin(t * 5.1 + 0.7) * 190,
      })),
    ),
  );
  results.push(
    await measure("翻页 + 炸开 + 星座显形(1.2s)", 1200, async () => {
      await cdp!.send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x: 720,
        y: 450,
        deltaX: 0,
        deltaY: 120,
      });
    }),
  );
  await sleep(700);
  results.push(await measure("背景星座静止", 3000));
  results.push(
    await measure("背景轻尾流持续划动", 3000, () =>
      movePointer(3000, (t) => ({
        x: 720 + Math.sin(t * 3.1) * 560,
        y: 450 + Math.cos(t * 2.3) * 300,
      })),
    ),
  );

  const scrollY = await evaluate<number>("window.scrollY");
  const output = {
    url,
    timestamp: new Date().toISOString(),
    mode: vsync ? "vsync" : "unthrottled",
    viewport: "1440x900@1",
    gpuInfo,
    logicalCpuCount: navigator.hardwareConcurrency,
    scrollY,
    results,
  };
  console.log(JSON.stringify(output, null, 2));
  if (out) writeFileSync(out, JSON.stringify(output, null, 2));
} finally {
  cdp?.close();
  cpuSampler.kill();
  gpuSampler.kill();
  chrome.kill();
  try {
    if (process.platform === "win32") {
      execFileSync("taskkill", ["/PID", String(chromePid), "/T", "/F"], { stdio: "ignore" });
    }
  } catch {}
  await sleep(300);
  try {
    rmSync(profileDir, { recursive: true, force: true });
  } catch {}
}
