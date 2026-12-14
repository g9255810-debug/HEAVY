// Shared face helpers (uses face-api.js loaded from the CDN)
const FACE_MODELS = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.12/model/';
let modelsReady = false, faceBackendName = '';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const faceBackend = () => faceBackendName || 'not started';

// A small line under the camera that shows what the detector is doing (bold when something is wrong)
function faceDebug(video, text, bad) {
  const holder = video.parentElement;
  let el = holder.querySelector('.facedbg');
  if (!el) {
    el = document.createElement('p'); el.className = 'facedbg';
    el.style.cssText = 'font-size:.8rem;margin:.3rem 0;word-break:break-word';
    video.insertAdjacentElement('afterend', el);
  }
  el.style.color = 'var(--cream)';
  el.style.fontWeight = bad ? '600' : '400';
  el.textContent = text;
}

async function loadFaceModels() {
  if (modelsReady) return;
  const st = document.getElementById('status');
  // 1. start the graphics engine (WebGL), or fall back to the slower CPU engine
  try {
    const ok = await faceapi.tf.setBackend('webgl');
    if (!ok) throw new Error('webgl not available');
    await faceapi.tf.ready();
  } catch (e) {
    await faceapi.tf.setBackend('cpu'); await faceapi.tf.ready();
  }
  faceBackendName = faceapi.tf.getBackend();
  // 2. download the three small models
  await faceapi.nets.tinyFaceDetector.loadFromUri(FACE_MODELS);
  await faceapi.nets.faceLandmark68Net.loadFromUri(FACE_MODELS);
  await faceapi.nets.faceRecognitionNet.loadFromUri(FACE_MODELS);
  // 3. warm up: the very first detection compiles the detector and can take a while
  if (st) st.textContent = 'Warming up the face detector (the first time can take up to 30 seconds)...';
  const c = document.createElement('canvas'); c.width = 160; c.height = 160;
  await faceapi.detectSingleFace(c, faceOpts());
  modelsReady = true;
}
async function startCamera(video) {
  const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: 640, height: 480 } });
  video.srcObject = s; await video.play();
  for (let i = 0; i < 50 && video.readyState < 2; i++) await sleep(100);   // wait until the camera really has a picture
}
function stopCamera(video) {
  if (video.srcObject) { video.srcObject.getTracks().forEach(t => t.stop()); video.srcObject = null; }
}
const faceOpts = () => new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.4 });
const readFaceFast = v => faceapi.detectSingleFace(v, faceOpts()).withFaceLandmarks();
const readFaceFull = v => faceapi.detectSingleFace(v, faceOpts()).withFaceLandmarks().withFaceDescriptor();
function eyeRatio(p) { const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y); return (d(p[1], p[5]) + d(p[2], p[4])) / (2 * d(p[0], p[3])); }
function eyeOpenness(r) { return (eyeRatio(r.landmarks.getLeftEye()) + eyeRatio(r.landmarks.getRightEye())) / 2; }

// Blink detector that adapts to each person's eyes. Call it with the eye openness of every frame.
// It returns true once, right after the eyes reopen following a blink.
function makeBlinkDetector() {
  let peak = 0, frames = 0, closed = false;
  return function (e) {
    frames++;
    peak = Math.max(e, peak * 0.998);
    if (frames < 8 || peak < 0.15) return false;
    if (!closed && e < peak * 0.72) closed = true;
    else if (closed && e > peak * 0.85) { closed = false; return true; }
    return false;
  };
}

// A small JPEG snapshot of the camera (for the gate register)
function snapshot(video) {
  const c = document.createElement('canvas');
  c.width = 240; c.height = Math.round(240 * (video.videoHeight || 180) / (video.videoWidth || 240));
  c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.55);
}

// Waits for a clear face (and a blink if asked) and returns { descriptor, photo }.
// Returns null if cancelled, timed out (only when timeoutMs is given), or the detector failed (the reason is shown under the camera).
async function waitForFace(video, opts = {}) {
  const needBlink = !!opts.needBlink, onStatus = opts.onStatus || (() => {}), cancelled = opts.cancelled || (() => false);
  const limitMs = opts.timeoutMs || 0;   // 0 = wait until a face is found or the scan is cancelled
  const started = Date.now();
  let blink = makeBlinkDetector(), frame = 0;
  onStatus('Looking for your face...');
  try {
    while (!cancelled()) {
      if (limitMs && Date.now() - started > limitMs) { onStatus('No face found in time. Face the light, move closer, and try again.'); return null; }
      if (!video.videoWidth) { faceDebug(video, 'The camera has no picture yet...'); await sleep(200); continue; }
      frame++;
      const t0 = performance.now();
      const r = await readFaceFast(video);
      faceDebug(video, 'Detector: ' + faceBackend() + ' | frame ' + frame + ' | ' + Math.round(performance.now() - t0) + ' ms | face: ' + (r ? 'yes' : 'no') + ' | picture ' + video.videoWidth + 'x' + video.videoHeight);
      if (!r) { onStatus('Looking for a face... (move closer, face the light)'); blink = makeBlinkDetector(); await sleep(120); continue; }
      let go = true;
      if (needBlink) { go = blink(eyeOpenness(r)); if (!go) onStatus('Face found. Blink once.'); }
      else onStatus('Face found. Hold still...');
      if (go) {
        const f = await readFaceFull(video);
        if (f) return { descriptor: Array.from(f.descriptor), photo: snapshot(video) };
        onStatus('Face not clear, hold still...'); blink = makeBlinkDetector();
      }
      await sleep(60);
    }
  } catch (e) {
    faceDebug(video, 'Face detector error: ' + e.message, true);
    onStatus('Face detector error: ' + e.message);
  }
  return null;
}