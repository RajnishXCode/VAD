// End-to-end check of the speech engine in headless Chrome, driven over the
// Chrome DevTools Protocol. It uses no extra npm dependencies.
//
//   pnpm build && pnpm start -p 3100
//   pnpm verify:browser            # in another terminal
//
// Chrome is started with a fake microphone that plays a speech recording, so
// speech detection runs on real audio without a physical microphone.
//
// Environment:
//   BASE_URL     Page to open (default http://127.0.0.1:3100)
//   CHROME_PATH  Chrome executable
//   TEST_AUDIO   WAV file used as microphone input (default: synthesized with macOS `say`)
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BASE_URL = process.env.BASE_URL ?? "http://127.0.0.1:3100";
const CHROME_PATH =
  process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const DEBUG_PORT = Number(process.env.CHROME_DEBUG_PORT ?? 9333);

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

class Cdp {
  #ws;
  #nextId = 1;
  #pending = new Map();
  #listeners = [];
  requests = [];
  consoleErrors = [];

  static async connect(url) {
    const cdp = new Cdp();
    cdp.#ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      cdp.#ws.addEventListener("open", resolve, { once: true });
      cdp.#ws.addEventListener("error", reject, { once: true });
    });
    cdp.#ws.addEventListener("message", (event) => cdp.#onMessage(JSON.parse(event.data)));
    return cdp;
  }

  #onMessage(message) {
    if (message.id !== undefined) {
      const pending = this.#pending.get(message.id);
      this.#pending.delete(message.id);
      if (message.error) {
        pending.reject(new Error(`${pending.method}: ${message.error.message}`));
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (message.method === "Network.requestWillBeSent") {
      this.requests.push({ url: message.params.request.url, sessionId: message.sessionId });
    }
    if (
      (message.method === "Runtime.exceptionThrown" || message.method === "Runtime.consoleAPICalled") &&
      (message.method === "Runtime.exceptionThrown" || ["error", "assert"].includes(message.params.type))
    ) {
      const description =
        message.params.exceptionDetails?.exception?.description ??
        message.params.args.map((arg) => arg.value ?? arg.description).join(" ");
      this.consoleErrors.push(description);
    }
    for (const listener of this.#listeners) {
      listener(message);
    }
  }

  onEvent(listener) {
    this.#listeners.push(listener);
  }

  send(method, params = {}, sessionId) {
    const id = this.#nextId++;
    this.#ws.send(JSON.stringify({ id, method, params, sessionId }));
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, method });
      setTimeout(() => {
        if (this.#pending.has(id)) {
          this.#pending.delete(id);
          reject(new Error(`${method}: timed out`));
        }
      }, 60_000);
    });
  }

  close() {
    this.#ws.close();
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeTestAudio(dir) {
  if (process.env.TEST_AUDIO) {
    return process.env.TEST_AUDIO;
  }
  // Speech, then pauses longer than the VAD's 1.4 s redemption window, so the
  // recording yields several speech segments per loop.
  const text =
    "Hello there. This is a test of the real time speech engine. [[slnc 2500]] Here comes a second sentence after a pause. [[slnc 2500]] And a third, shorter one.";
  const aiff = join(dir, "speech.aiff");
  const wav = join(dir, "speech.wav");
  execFileSync("say", ["-o", aiff, text]);
  execFileSync("afconvert", ["-f", "WAVE", "-d", "LEI16@48000", "-c", "1", aiff, wav]);
  return wav;
}

async function launchChrome(args) {
  const profileDir = mkdtempSync(join(tmpdir(), "speech-engine-chrome-"));
  const chrome = spawn(
    CHROME_PATH,
    [
      "--headless=new",
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      // Chrome's sandboxed audio service cannot read the fake-capture WAV on macOS.
      // This only affects the throwaway test browser, never the application.
      "--no-sandbox",
      "--autoplay-policy=no-user-gesture-required",
      ...args,
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  let version;
  for (let attempt = 0; attempt < 100 && !version; attempt++) {
    try {
      version = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`)).json();
    } catch {
      await sleep(100);
    }
  }
  if (!version) {
    chrome.kill();
    throw new Error("Chrome did not start. Set CHROME_PATH to a Chrome or Chromium executable.");
  }
  return {
    version,
    async close() {
      try {
        const cdp = await Cdp.connect(version.webSocketDebuggerUrl);
        await cdp.send("Browser.close");
        cdp.close();
      } catch {
        chrome.kill();
      }
      await sleep(300);
      rmSync(profileDir, { recursive: true, force: true });
    },
  };
}

async function openPage(cdp) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  // Attach to workers so their requests and errors are visible too.
  const workers = [];
  cdp.onEvent((message) => {
    if (message.method === "Target.attachedToTarget" && message.params.targetInfo.type !== "page") {
      workers.push({
        type: message.params.targetInfo.type,
        url: message.params.targetInfo.url,
        sessionId: message.params.sessionId,
      });
      void cdp.send("Runtime.enable", {}, message.params.sessionId);
      void cdp.send("Network.enable", {}, message.params.sessionId);
    }
  });
  await cdp.send("Target.setAutoAttach", { autoAttach: true, flatten: true, waitForDebuggerOnStart: false }, sessionId);
  await cdp.send("Page.enable", {}, sessionId);
  await cdp.send("Runtime.enable", {}, sessionId);
  await cdp.send("Network.enable", {}, sessionId);

  // Counts microphone streams and keeps their tracks, so the test can check
  // that at most one stream is live and that all are released on stop.
  await cdp.send(
    "Page.addScriptToEvaluateOnNewDocument",
    {
      source: `(() => {
        const probe = { calls: 0, tracks: [] };
        window.__micProbe = probe;
        const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async (constraints) => {
          probe.calls += 1;
          const stream = await getUserMedia(constraints);
          probe.tracks.push(...stream.getTracks());
          return stream;
        };
      })();`,
    },
    sessionId,
  );

  const page = {
    sessionId,
    workers,
    evaluate: async (expression) => {
      const { result, exceptionDetails } = await cdp.send(
        "Runtime.evaluate",
        { expression, returnByValue: true, awaitPromise: true },
        sessionId,
      );
      if (exceptionDetails) {
        throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      }
      return result.value;
    },
    text: (id) => page.evaluate(`document.getElementById(${JSON.stringify(id)})?.textContent ?? null`),
    waitFor: async (description, expression, timeoutMs = 30_000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (await page.evaluate(expression)) {
          return true;
        }
        await sleep(150);
      }
      throw new Error(`Timed out waiting for: ${description}`);
    },
    /**
     * Clicks until the click has an effect. Clicks are ignored before React
     * hydrates the server-rendered HTML, so retrying is how the harness detects
     * that the page is interactive.
     */
    clickUntil: async (id, effect, timeoutMs = 30_000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        await page.click(id);
        await sleep(250);
        if (await page.evaluate(effect)) {
          return;
        }
      }
      throw new Error(`Timed out clicking #${id} until: ${effect}`);
    },
    /** A real mouse click, so the page receives a trusted user gesture. */
    click: async (id) => {
      const rect = await page.evaluate(`(() => {
        const element = document.getElementById(${JSON.stringify(id)});
        if (!element || element.disabled) { return null; }
        // The dashboard is taller than the viewport; a click at off-screen
        // coordinates would hit nothing.
        element.scrollIntoView({ block: "center", inline: "center" });
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x: x + width / 2, y: y + height / 2 };
      })()`);
      if (!rect) {
        return false;
      }
      await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", button: "left", clickCount: 1, ...rect }, sessionId);
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", button: "left", clickCount: 1, ...rect }, sessionId);
      return true;
    },
  };
  return page;
}

const liveTracks = (page) => page.evaluate("window.__micProbe.tracks.filter((t) => t.readyState === 'live').length");
const trackStates = (page) => page.evaluate("window.__micProbe.tracks.map((t) => t.readyState).join(',')");
// Idle alone can be a gap between queued operations, so wait for a state that
// has stayed idle (with Stop disabled) for several consecutive samples.
async function waitForQuiet(page) {
  let quietSamples = 0;
  const deadline = Date.now() + 30_000;
  while (quietSamples < 4) {
    if (Date.now() > deadline) {
      throw new Error("Timed out waiting for the engine to settle after rapid Start/Stop");
    }
    const quiet = await page.evaluate(
      `document.getElementById('status-activity').dataset.activity === 'idle' && document.getElementById('btn-stop').disabled`,
    );
    quietSamples = quiet ? quietSamples + 1 : 0;
    await sleep(250);
  }
}

async function verifyHappyPath(audioFile) {
  console.log("\n== Speech detection over a fake microphone ==");
  const chrome = await launchChrome([
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    `--use-file-for-fake-audio-capture=${audioFile}`,
  ]);
  const cdp = await Cdp.connect(chrome.version.webSocketDebuggerUrl);
  let page;
  try {
    page = await openPage(cdp);
    await cdp.send("Page.navigate", { url: BASE_URL }, page.sessionId);
    await page.waitFor("dashboard", `!!document.getElementById('btn-start')`);
    check("initial state", (await page.text("status-init")) === "Uninitialized" && (await page.text("status-activity")) === "Idle");

    await page.clickUntil("btn-initialize", `document.getElementById('status-init').textContent !== 'Uninitialized'`);
    await page.waitFor("engine ready", `document.getElementById('status-init').textContent === 'Ready'`, 60_000);
    check("initialize() reaches Ready without requesting the microphone", (await liveTracks(page)) === 0 && (await page.evaluate("window.__micProbe.calls")) === 0);

    const workerNames = [];
    for (const worker of page.workers) {
      const { result } = await cdp.send("Runtime.evaluate", { expression: "globalThis.self?.name ?? ''", returnByValue: true }, worker.sessionId);
      worker.name = result.value ?? "";
      if (worker.type === "worker") {
        workerNames.push(worker.name);
      }
    }
    check(
      "ONNX Runtime proxy worker is running",
      workerNames.includes("ort-wasm-proxy-worker"),
      `workers: ${JSON.stringify(workerNames)}`,
    );

    const assetRequests = cdp.requests.filter((request) => request.url.includes("/models/vad/"));
    const ortWorker = page.workers.find((worker) => worker.name === "ort-wasm-proxy-worker");
    const fetchedByWorker = assetRequests.filter((request) => request.sessionId === ortWorker?.sessionId).map((request) => request.url.split("/").pop());
    check("ONNX WASM runtime is loaded from local assets", ["ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"].every((file) => assetRequests.some((r) => r.url.endsWith(file))), `requested: ${JSON.stringify(assetRequests.map((r) => r.url.split("/").pop()))}`);
    check("ONNX WASM runtime is fetched by the proxy worker", ["ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"].every((file) => fetchedByWorker.includes(file)), `fetched by worker: ${JSON.stringify(fetchedByWorker)}`);

    await page.evaluate(`(() => {
      window.__callbacks = [];
      const element = document.getElementById('last-callback');
      new MutationObserver(() => window.__callbacks.push(element.textContent)).observe(element, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    })()`);
    await page.click("btn-start");
    await page.waitFor("listening", `document.getElementById('status-activity').dataset.activity === 'listening'`);
    check(
      "VAD AudioWorklet is running (capture and 16 kHz resampling)",
      page.workers.some((worker) => worker.type === "worklet"),
      `targets: ${JSON.stringify([...new Set(page.workers.map((w) => `${w.type}:${w.name}`))])}`,
    );
    check("start() captures the microphone", (await page.text("status-mic")) === "Active" && (await liveTracks(page)) === 1, `mic: ${await page.text("status-mic")}, mic sample rate: ${await page.text("microphone-sample-rate")}`);
    check("at most one microphone stream is open", (await page.evaluate("window.__micProbe.calls")) === 1, `getUserMedia calls: ${await page.evaluate("window.__micProbe.calls")}`);

    await page.click("btn-start");
    await sleep(500);
    check("start() while already listening does not open another stream", (await page.evaluate("window.__micProbe.calls")) === 1 && (await liveTracks(page)) === 1);

    await page.waitFor("speech start", `document.getElementById('status-activity').dataset.activity === 'speaking'`, 60_000);
    check("speech-start is detected (VAD status: Speaking)", true);

    await page.waitFor("a completed segment", `Number(document.getElementById('segment-count').textContent) >= 1`, 60_000);
    const segments = await page.evaluate("[...document.querySelectorAll('#segment-list tbody tr')].map((row) => [...row.cells].map((c) => c.textContent))");
    const newest = segments[0];
    const samples = Number(newest[3]);
    const durationMs = Number(newest[2]);
    check("segment metadata is consistent", Number(newest[4]) === 16000 && samples % 512 === 0 && Math.abs(durationMs - samples / 16) <= 1, `newest segment: ${JSON.stringify(newest)}`);
    check("latest segment duration is shown", /^\d+ ms$/.test(await page.text("latest-segment-duration")), `${await page.text("latest-segment-duration")}`);
    const callbacks = await page.evaluate("window.__callbacks");
    check("onSpeechStart callback fired", callbacks.includes("speech-start"), JSON.stringify(callbacks.slice(0, 3)));
    check("onSpeechEnd callback fired with 16 kHz audio", callbacks.some((c) => c.startsWith("speech-end") && c.endsWith("16000 Hz")), callbacks.find((c) => c.startsWith("speech-end")));

    console.log("\n== Segment playback ==");
    const playButton = `btn-play-${Number(newest[0])}`;
    const playLabel = `document.getElementById('${playButton}').textContent`;
    const playbackStartedAt = Date.now();
    await page.click(playButton);
    await page.waitFor("segment playing", `${playLabel} === 'Stop'`, 5_000);
    check("Play starts playback of the segment", true);
    await page.waitFor("playback finished", `${playLabel} === 'Play'`, durationMs + 5_000);
    const playbackMs = Date.now() - playbackStartedAt;
    check(
      "playback lasts about as long as the segment",
      playbackMs >= durationMs * 0.9 && playbackMs <= durationMs + 3_000,
      `${playbackMs} ms for a ${durationMs} ms segment`,
    );

    await page.click(playButton);
    await page.waitFor("playing again", `${playLabel} === 'Stop'`, 5_000);
    await page.click(playButton);
    await page.waitFor("stopped manually", `${playLabel} === 'Play'`, 5_000);
    check("Stop ends playback early", true);

    await page.click("btn-stop");
    await page.waitFor("idle", `document.getElementById('status-activity').dataset.activity === 'idle'`);
    check("stop() releases the microphone", (await liveTracks(page)) === 0 && (await page.text("status-mic")) === "Released");
    const countAfterStop = Number(await page.text("segment-count"));
    await sleep(2000);
    check("no segments are produced after stop()", Number(await page.text("segment-count")) === countAfterStop);

    console.log("\n== Rapid Start/Stop ==");
    const callsBefore = await page.evaluate("window.__micProbe.calls");
    // Clicks are spaced by a few animation frames: buttons are disabled while
    // inactive, so an instantaneous burst would only reach the enabled ones.
    for (const id of ["btn-start", "btn-stop", "btn-start", "btn-stop", "btn-start", "btn-stop"]) {
      await page.click(id);
      await sleep(120);
    }
    await waitForQuiet(page);
    check(
      "rapid Start/Stop ends idle with no live microphone stream",
      (await liveTracks(page)) === 0,
      `getUserMedia calls added: ${(await page.evaluate("window.__micProbe.calls")) - callsBefore}, track states: ${await trackStates(page)}`,
    );

    await page.click("btn-start");
    await page.waitFor("listening again", `document.getElementById('status-activity').dataset.activity === 'listening'`);
    check("start() works again after the rapid sequence", (await liveTracks(page)) === 1);
    await page.click("btn-stop");
    await page.waitFor("idle again", `document.getElementById('status-activity').dataset.activity === 'idle'`);

    console.log("\n== Dispose and re-initialize ==");
    await page.click("btn-dispose");
    await page.waitFor("disposed", `document.getElementById('status-init').textContent === 'Uninitialized'`);
    check("dispose() returns the engine to Uninitialized and clears segments", Number(await page.text("segment-count")) === 0 && (await liveTracks(page)) === 0);
    await page.click("btn-initialize");
    await page.waitFor("ready again", `document.getElementById('status-init').textContent === 'Ready'`, 60_000);
    check("initialize() works again after dispose()", true);
    await page.click("btn-start");
    await page.waitFor("listening after re-initialize", `document.getElementById('status-activity').dataset.activity === 'listening'`);
    await page.click("btn-stop");
    await page.waitFor("idle after re-initialize", `document.getElementById('status-activity').dataset.activity === 'idle'`);
    check("start()/stop() work after re-initialize", (await liveTracks(page)) === 0);

    console.log("\n== Network ==");
    const origin = new URL(BASE_URL).origin;
    const external = [...new Set(cdp.requests.map((request) => request.url).filter((url) => !url.startsWith(origin) && !url.startsWith("data:") && !url.startsWith("blob:")))];
    check("every request goes to the app's own origin", external.length === 0, external.length ? `external: ${JSON.stringify(external)}` : `${cdp.requests.length} requests, all same-origin`);
    const pageErrors = cdp.consoleErrors.filter((error) => !error.includes("favicon"));
    check("no console errors or uncaught exceptions", pageErrors.length === 0, pageErrors.join(" | "));
  } catch (error) {
    await diagnose(cdp, page);
    throw error;
  } finally {
    cdp.close();
    await chrome.close();
  }
}

/** Prints what the page reports, to explain a failed step. */
async function diagnose(cdp, page) {
  if (!page) {
    return;
  }
  for (const id of ["status-init", "status-mic", "status-activity", "error-message"]) {
    console.log(`  ${id}: ${await page.text(id)}`);
  }
  console.log(`  workers: ${JSON.stringify(page.workers.map((worker) => `${worker.type}:${worker.name ?? "?"}`))}`);
  console.log(`  asset requests: ${JSON.stringify(cdp.requests.filter((r) => r.url.includes("/models/")).map((r) => r.url.split("/").pop()))}`);
  console.log(`  console: ${cdp.consoleErrors.join(" | ") || "(no errors)"}`);
}

async function verifyPermissionDenied() {
  console.log("\n== Microphone permission denied ==");
  // Without the auto-accept flag, headless Chrome denies microphone prompts.
  const chrome = await launchChrome(["--use-fake-device-for-media-stream"]);
  const cdp = await Cdp.connect(chrome.version.webSocketDebuggerUrl);
  try {
    const page = await openPage(cdp);
    await cdp.send("Page.navigate", { url: BASE_URL }, page.sessionId);
    await page.clickUntil("btn-start", `document.getElementById('status-mic').textContent !== 'Released'`);
    await page.waitFor("denied", `document.getElementById('status-mic').textContent !== 'Released'`, 20_000);
    const mic = await page.text("status-mic");
    const error = await page.text("error-message");
    check("a denied prompt is reported as a permission error", mic === "Permission denied" && error.startsWith("permission-denied:"), `mic: ${mic}, error: ${error}`);
    check("a denied prompt leaves the engine idle and reusable", (await page.text("status-activity")) === "Idle" && (await page.text("status-init")) === "Ready" && (await liveTracks(page)) === 0);
  } finally {
    cdp.close();
    await chrome.close();
  }
}

const scratchDir = mkdtempSync(join(tmpdir(), "speech-engine-verify-"));
try {
  const audioFile = makeTestAudio(scratchDir);
  await verifyHappyPath(audioFile);
  await verifyPermissionDenied();
} catch (error) {
  check("verification completed without harness errors", false, error.message);
} finally {
  rmSync(scratchDir, { recursive: true, force: true });
}

const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length > 0 ? 1 : 0);
