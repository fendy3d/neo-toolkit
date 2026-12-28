import { spawn } from 'node:child_process';

// While the foot stays down the scanner reports "pressed" again and again, about 5 times a second.
const STEP_GAP_MS = 600;

/** Answers true for the first report of a step and false for its repeats. */
export function onePerStep(now = Date.now) {
  let last = -Infinity;
  return () => {
    const t = now();
    const isNew = t - last >= STEP_GAP_MS;
    last = t;
    return isNew;
  };
}

/**
 * Runs the pedal helper (native/) and tells 'ready' (a scanner with a pedal is there), 'press' (one per step)
 * and 'lost' (it was unplugged). The helper ends by itself when its input closes, so also if the app crashes.
 * Returns the function that stops it.
 */
export function startPedal(exe, tell, { args = [], retryMs = 3000 } = {}) {
  let stopped = false, ready = false, child = null, timer = null;

  function run() {
    const isStep = onePerStep();
    let rest = '', missing = false;
    child = spawn(exe, args, { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    child.on('error', () => { missing = true; });
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (text) => {
      const lines = (rest + text).split(/\r?\n/);
      rest = lines.pop();
      for (const line of lines) {
        if (stopped) return;
        if (line === 'ready') { ready = true; tell('ready'); }
        if (line === 'lost') { ready = false; tell('lost'); }
        if (line === 'press' && isStep()) tell('press');
      }
    });
    child.on('close', () => {
      if (stopped || missing) return;
      if (ready) { ready = false; tell('lost'); }
      timer = setTimeout(run, retryMs);
    });
  }
  run();

  return () => {
    stopped = true;
    clearTimeout(timer);
    child.stdin.end();
  };
}
