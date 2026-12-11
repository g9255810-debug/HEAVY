// Shared face helpers (uses face-api.js loaded from the CDN)
const FACE_MODELS = 'https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.12/model/';
let modelsReady = false;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function loadFaceModels() {
  if (modelsReady) return;
  await faceapi.nets.tinyFaceDetector.loadFromUri(FACE_MODELS);
  await faceapi.nets.faceLandmark68Net.loadFromUri(FACE_MODELS);
  await faceapi.nets.faceRecognitionNet.loadFromUri(FACE_MODELS);
  modelsReady = true;
}
async function startCamera(video) {
  const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: 640, height: 480 } });
  video.srcObject = s; await video.play();
}
function stopCamera(video) {
  if (video.srcObject) { video.srcObject.getTracks().forEach(t => t.stop()); video.srcObject = null; }
}
const faceOpts = () => new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.5 });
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