import { clamp, formatTime, FrameTable, VideoStopwatch } from './core.v1.mjs';

const $ = id => document.getElementById(id);
const video = $('review-video');
const canvas = $('drawing-canvas');
const context = canvas.getContext('2d');
const stopwatch = new VideoStopwatch();
const state = {
  file: null, url: null, ready: false, rate: 1, frames: null, worker: null,
  displayedTime: null, selectedFrame: null, seekTarget: null, seekQueued: null, seekBusy: false,
  draw: false, ink: '#ff3347', width: 4, strokes: [], stroke: null,
  recorded: false, saved: false, fineOrigin: null, wakeLock: null, format: '', opening: false
};

function notify(message) {
  $('notice').textContent = message;
  $('notice').hidden = !message;
}

function setDrawing(enabled) {
  state.draw = enabled;
  state.stroke = null;
  if (enabled) video.pause();
  canvas.classList.toggle('enabled', enabled);
  $('draw-toggle').setAttribute('aria-pressed', String(enabled));
  $('draw-toggle').classList.toggle('selected', enabled);
  renderDrawing();
}

function reviewTime() {
  if (!video.paused) return video.currentTime;
  return state.selectedFrame ?? state.displayedTime ?? state.frames?.atOrBefore(video.currentTime) ?? video.currentTime;
}

function repaint() {
  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  const time = state.seekTarget ?? (state.ready ? video.currentTime : 0);
  $('video-position').value = formatTime(time) + ' / ' + formatTime(duration);
  $('elapsed').value = formatTime(stopwatch.read(state.seekTarget ?? reviewTime()));
  $('timer-toggle').textContent = stopwatch.running ? 'Stop' : 'Start';
  $('play').textContent = video.paused ? 'Play' : 'Pause';
  $('play').setAttribute('aria-label', video.paused ? 'Play' : 'Pause');
  $('timeline').max = String(duration || 1);
  $('timeline').value = String(time);
  $('timeline').disabled = !state.ready;
  $('fine-scrub').setAttribute('aria-valuenow', String(time));
  $('fine-scrub').setAttribute('aria-valuemax', String(duration));
  $('fine-scrub').setAttribute('aria-valuetext', formatTime(time));
  $('fine-scrub').setAttribute('aria-disabled', String(!state.ready));
  for (const id of ['play', 'previous-frame', 'next-frame', 'timer-toggle']) {
    $(id).disabled = !state.ready || state.seekBusy || video.seeking;
  }
  $('timer-reset').disabled = !state.ready;
  $('seeking').hidden = !state.seekBusy && !video.seeking;
  $('undo').disabled = !state.strokes.length;
  $('clear-drawing').disabled = !state.strokes.length;
}

function frameCallback(_time, metadata) {
  if (state.ready && !state.seekBusy && !video.seeking && !state.seekQueued) {
    state.displayedTime = metadata.mediaTime;
    repaint();
  }
  video.requestVideoFrameCallback(frameCallback);
}
if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(frameCallback);

function animationTick() {
  if (!video.paused) repaint();
  requestAnimationFrame(animationTick);
}
requestAnimationFrame(animationTick);

async function openVideo(file, recorded = false) {
  if (!file || state.opening) return;
  if (state.recorded && !state.saved && state.file &&
      !window.confirm('Replace this review? Use Save recording first if you want to keep the current recording.')) return;
  video.pause();
  state.opening = true;
  notify('Opening video…');
  const nextURL = URL.createObjectURL(file);
  const probe = document.createElement('video');
  probe.preload = 'metadata';
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('This video took too long to open.')), 20000);
      const finish = callback => {
        clearTimeout(timeout);
        probe.onloadedmetadata = null;
        probe.onerror = null;
        callback();
      };
      probe.onloadedmetadata = () => finish(resolve);
      probe.onerror = () => finish(() => reject(new Error('This video format cannot be played on this device.')));
      probe.src = nextURL;
    });
    if (!Number.isFinite(probe.duration) || probe.duration <= 0 || !probe.videoWidth) {
      throw new Error('This file has no playable video track.');
    }
  } catch (error) {
    URL.revokeObjectURL(nextURL);
    state.opening = false;
    notify(error.message);
    return;
  } finally {
    probe.removeAttribute('src');
    probe.load();
  }

  state.worker?.terminate();
  if (state.url) URL.revokeObjectURL(state.url);
  state.opening = false;
  state.format = '';
  state.file = file;
  state.url = nextURL;
  state.frames = null;
  state.displayedTime = null;
  state.selectedFrame = null;
  state.seekTarget = null;
  state.seekQueued = null;
  state.seekBusy = false;
  state.ready = false;
  state.rate = 1;
  state.recorded = recorded;
  state.saved = false;
  state.strokes = [];
  stopwatch.reset();
  setDrawing(false);
  for (const button of document.querySelectorAll('[data-speed]')) {
    const selected = Number(button.dataset.speed) === 1;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  }
  $('empty-state').hidden = true;
  $('video-frame').hidden = false;
  $('save-recording').hidden = !recorded;
  $('manual-fps').hidden = true;
  $('frame-status').hidden = false;
  $('frame-message').textContent = 'Reading frame timing…';
  video.src = nextURL;
  video.playbackRate = 1;
  video.load();
  notify('');

  try {
    const worker = new Worker(new URL('./frame-worker.v1.mjs', import.meta.url), { type: 'module' });
    state.worker = worker;
    worker.onmessage = event => {
      if (state.worker !== worker) return;
      if (event.data.unavailable) {
        manualFrameStep();
      } else {
        state.frames = new FrameTable(event.data.times);
        const format = event.data.variable ? 'variable frame timing' : event.data.fps.toFixed(2).replace(/\.00$/, '') + ' fps';
        $('frame-message').textContent = 'Source frame timing loaded';
        state.format = format;
        updateClipInfo();
      }
      worker.terminate();
      state.worker = null;
    };
    worker.onerror = () => {
      if (state.worker !== worker) return;
      worker.terminate();
      state.worker = null;
      manualFrameStep();
    };
    worker.postMessage(file);
  } catch {
    manualFrameStep();
  }
}

function manualFrameStep() {
  $('frame-message').textContent = 'Choose the source frame rate for approximate steps';
  $('manual-fps').hidden = false;
}

function updateClipInfo() {
  $('clip-info').textContent = state.file.name + ' · ' + video.videoWidth + ' × ' +
    video.videoHeight + (state.format ? ' · ' + state.format : '');
}

video.addEventListener('loadedmetadata', () => {
  state.ready = true;
  video.playbackRate = state.rate;
  updateClipInfo();
  fitVideo();
  repaint();
});
video.addEventListener('error', () => {
  if (!state.file) return;
  state.ready = false;
  notify('This video could not be decoded. Try an H.264 or HEVC MP4/MOV supported by your iPad.');
  repaint();
});

function fitVideo() {
  if (!video.videoWidth) return;
  const stage = $('stage').getBoundingClientRect();
  const ratio = video.videoWidth / video.videoHeight;
  const width = Math.max(1, Math.min(stage.width - 2, (stage.height - 2) * ratio));
  const frame = $('video-frame');
  frame.style.width = width + 'px';
  frame.style.height = width / ratio + 'px';
  resizeCanvas();
}
new ResizeObserver(fitVideo).observe($('stage'));

function requestSeek(time, exact = false) {
  if (!state.ready) return;
  video.pause();
  const target = clamp(time, 0, video.duration);
  state.seekTarget = target;
  const frame = exact && state.frames ? state.frames.atOrBefore(target) : null;
  const next = frame === null ? 0 : state.frames.step(frame, 1);
  const interval = next > frame ? next - frame : video.duration - (frame ?? 0);
  const inset = Math.min(0.0001, Math.max(0.0000001, interval * 0.01));
  state.seekQueued = {
    time: frame === null ? target : Math.min(video.duration, frame + inset),
    frameTime: frame
  };
  state.displayedTime = null;
  pumpSeek();
  repaint();
}

function pumpSeek() {
  if (state.seekBusy || !state.seekQueued) return;
  const request = state.seekQueued;
  state.seekQueued = null;
  state.seekBusy = true;
  const before = video.currentTime;
  state.selectedFrame = request.frameTime;
  video.currentTime = request.time;
  if (!video.seeking && Math.abs(before - request.time) < 0.000001) {
    queueMicrotask(finishSeek);
  }
}

function finishSeek() {
  state.seekBusy = false;
  if (state.seekQueued) {
    pumpSeek();
  } else {
    state.seekTarget = null;
  }
  repaint();
}
video.addEventListener('seeked', finishSeek);
video.addEventListener('timeupdate', repaint);
video.addEventListener('pause', repaint);
video.addEventListener('play', () => {
  state.selectedFrame = null;
  setDrawing(false);
  repaint();
  acquireWakeLock();
});
video.addEventListener('ended', () => {
  if (stopwatch.running) stopwatch.toggle(video.duration);
  repaint();
});

$('play').addEventListener('click', async () => {
  if (!state.ready) return;
  if (!video.paused) {
    video.pause();
    return;
  }
  setDrawing(false);
  try {
    if (video.currentTime >= video.duration - 0.001) video.currentTime = 0;
    video.playbackRate = state.rate;
    await video.play();
  } catch {
    notify('Playback could not start. Try importing a compatible local video.');
  }
  repaint();
});
for (const button of document.querySelectorAll('[data-speed]')) {
  button.addEventListener('click', () => {
    const rate = Number(button.dataset.speed);
    try {
      video.playbackRate = rate;
      state.rate = rate;
      for (const item of document.querySelectorAll('[data-speed]')) {
        const selected = item === button;
        item.classList.toggle('selected', selected);
        item.setAttribute('aria-pressed', String(selected));
      }
    } catch {
      notify('This browser cannot play at that speed.');
    }
  });
}

$('timer-toggle').addEventListener('click', () => {
  stopwatch.toggle(reviewTime());
  repaint();
});
$('timer-reset').addEventListener('click', () => {
  stopwatch.reset();
  repaint();
});

$('timeline').addEventListener('input', event => requestSeek(Number(event.target.value)));
$('timeline').addEventListener('change', event => requestSeek(Number(event.target.value), true));
$('fine-scrub').addEventListener('pointerdown', event => {
  if (!state.ready) return;
  event.preventDefault();
  video.pause();
  state.fineOrigin = { x: event.clientX, time: video.currentTime };
  event.currentTarget.setPointerCapture(event.pointerId);
});
$('fine-scrub').addEventListener('pointermove', event => {
  if (!state.fineOrigin) return;
  const delta = (event.clientX - state.fineOrigin.x) * 0.006;
  requestSeek(state.fineOrigin.time + delta);
});
function releaseFine(event) {
  if (!state.fineOrigin) return;
  const time = state.fineOrigin.time + (event.clientX - state.fineOrigin.x) * 0.006;
  state.fineOrigin = null;
  requestSeek(time, true);
}
$('fine-scrub').addEventListener('pointerup', releaseFine);
$('fine-scrub').addEventListener('pointercancel', releaseFine);

function stepFrame(direction) {
  if (!state.ready) return;
  video.pause();
  const time = reviewTime();
  const target = state.frames
    ? state.frames.step(time, direction)
    : time + direction / Number($('fps').value);
  requestSeek(target, Boolean(state.frames));
}
$('previous-frame').addEventListener('click', () => stepFrame(-1));
$('next-frame').addEventListener('click', () => stepFrame(1));
$('fine-scrub').addEventListener('keydown', event => {
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    stepFrame(event.key === 'ArrowLeft' ? -1 : 1);
  }
});

function resizeCanvas() {
  const bounds = canvas.getBoundingClientRect();
  const scale = Math.min(3, window.devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.round(bounds.width * scale));
  canvas.height = Math.max(1, Math.round(bounds.height * scale));
  renderDrawing();
}
function renderDrawing() {
  context.clearRect(0, 0, canvas.width, canvas.height);
  const bounds = canvas.getBoundingClientRect();
  const scale = canvas.width / Math.max(1, bounds.width);
  for (const stroke of state.stroke ? state.strokes.concat(state.stroke) : state.strokes) {
    const first = stroke.points[0];
    if (!first) continue;
    context.strokeStyle = stroke.ink;
    context.fillStyle = stroke.ink;
    context.lineWidth = stroke.width * scale;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.beginPath();
    if (stroke.points.length === 1) {
      context.arc(first.x * canvas.width, first.y * canvas.height, context.lineWidth / 2, 0, Math.PI * 2);
      context.fill();
    } else {
      context.moveTo(first.x * canvas.width, first.y * canvas.height);
      for (const point of stroke.points.slice(1)) context.lineTo(point.x * canvas.width, point.y * canvas.height);
      context.stroke();
    }
  }
}
function pointFor(event) {
  const rect = canvas.getBoundingClientRect();
  return { x: clamp((event.clientX - rect.left) / rect.width, 0, 1),
    y: clamp((event.clientY - rect.top) / rect.height, 0, 1) };
}
canvas.addEventListener('pointerdown', event => {
  if (!state.draw || !state.ready || !event.isPrimary) return;
  event.preventDefault();
  canvas.setPointerCapture(event.pointerId);
  state.stroke = { ink: state.ink, width: state.width, points: [pointFor(event)] };
  renderDrawing();
});
canvas.addEventListener('pointermove', event => {
  if (!state.stroke || !event.isPrimary) return;
  const points = event.getCoalescedEvents ? event.getCoalescedEvents() : [event];
  for (const point of points) state.stroke.points.push(pointFor(point));
  renderDrawing();
});
function finishStroke() {
  if (state.stroke) state.strokes.push(state.stroke);
  state.stroke = null;
  renderDrawing();
  repaint();
}
canvas.addEventListener('pointerup', finishStroke);
canvas.addEventListener('pointercancel', finishStroke);
$('draw-toggle').addEventListener('click', () => setDrawing(!state.draw));
for (const button of document.querySelectorAll('[data-colour], [data-width]')) {
  button.addEventListener('click', () => {
    const attribute = button.dataset.colour ? 'colour' : 'width';
    if (attribute === 'colour') state.ink = button.dataset.colour;
    else state.width = Number(button.dataset.width);
    for (const item of document.querySelectorAll('[data-' + attribute + ']')) {
      const selected = item === button;
      item.classList.toggle('selected', selected);
      item.setAttribute('aria-pressed', String(selected));
    }
    setDrawing(true);
  });
}
$('undo').addEventListener('click', () => { state.strokes.pop(); renderDrawing(); repaint(); });
$('clear-drawing').addEventListener('click', () => { state.strokes = []; renderDrawing(); repaint(); });

for (const id of ['import-video', 'empty-import']) {
  $(id).addEventListener('click', () => $('file-input').click());
}
$('file-input').addEventListener('change', event => {
  openVideo(event.target.files[0]);
  event.target.value = '';
});
$('camera-input').addEventListener('change', event => {
  openVideo(event.target.files[0], true);
  event.target.value = '';
});
$('help-open').addEventListener('click', () => {
  video.pause();
  $('help-dialog').showModal();
});

async function acquireWakeLock() {
  if (!navigator.wakeLock || document.hidden) return;
  try { state.wakeLock = await navigator.wakeLock.request('screen'); } catch {}
}

let stream = null;
let recorder = null;
let recordingChunks = [];
let cameraRequest = 0;
let recordingStart = 0;
let recordingTick = null;
const cameraDialog = $('camera-dialog');

async function startCamera() {
  const request = ++cameraRequest;
  stopStream();
  $('record').disabled = true;
  $('camera-status').textContent = 'Opening camera…';
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    $('camera-status').textContent = 'Use iPad camera to record a clip.';
    return;
  }
  const mode = $('camera-mode').value;
  let constraints = { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } };
  if (mode === '4k') {
    constraints = { facingMode: { ideal: 'environment' }, width: { exact: 3840 },
      height: { exact: 2160 }, frameRate: { exact: 60 } };
  } else if (mode === '120') {
    constraints = { facingMode: { ideal: 'environment' }, width: { exact: 1920 },
      height: { exact: 1080 }, frameRate: { exact: 120 } };
  }
  try {
    const nextStream = await navigator.mediaDevices.getUserMedia({ video: constraints, audio: false });
    if (request !== cameraRequest || !cameraDialog.open) {
      nextStream.getTracks().forEach(track => track.stop());
      return;
    }
    stream = nextStream;
    const track = stream.getVideoTracks()[0];
    const settings = track.getSettings();
    $('camera-preview').srcObject = stream;
    await $('camera-preview').play();
    $('camera-status').textContent = (settings.width || '?') + ' × ' +
      (settings.height || '?') + ' · ' + Math.round(settings.frameRate || 0) + ' fps';
    $('record').disabled = false;
    track.addEventListener('ended', () => {
      if (recorder?.state === 'recording') recorder.stop();
    });
    acquireWakeLock();
  } catch (error) {
    if (request !== cameraRequest) return;
    $('camera-status').textContent = error.name === 'OverconstrainedError'
      ? 'This format is unavailable in the browser. Choose Auto or use iPad camera.'
      : 'Camera access is unavailable. Use iPad camera or import a clip.';
  }
}

function stopStream() {
  stream?.getTracks().forEach(track => track.stop());
  stream = null;
  $('camera-preview').srcObject = null;
}
for (const id of ['open-camera', 'empty-record']) {
  $(id).addEventListener('click', () => {
    video.pause();
    cameraDialog.showModal();
    startCamera();
  });
}
$('camera-mode').addEventListener('change', startCamera);
cameraDialog.addEventListener('close', () => {
  cameraRequest++;
  stopStream();
});
cameraDialog.addEventListener('cancel', event => {
  if (recorder?.state === 'recording') event.preventDefault();
});
$('system-camera').addEventListener('click', () => {
  cameraDialog.close();
  $('camera-input').click();
});

function resetRecordControls() {
  clearInterval(recordingTick);
  recordingTick = null;
  $('camera-mode').disabled = false;
  $('camera-close').disabled = false;
  $('system-camera').disabled = false;
  $('record').classList.remove('recording');
  $('record').textContent = 'Record';
  $('record').disabled = !stream;
}

$('record').addEventListener('click', () => {
  if (recorder?.state === 'recording') {
    recorder.stop();
    $('record').disabled = true;
    $('camera-status').textContent = 'Finishing clip…';
    return;
  }
  if (!stream) return;
  recordingChunks = [];
  const type = ['video/mp4', 'video/webm;codecs=vp9', 'video/webm'].find(value => MediaRecorder.isTypeSupported(value));
  const settings = stream.getVideoTracks()[0].getSettings();
  const bitrate = settings.width >= 3840 ? 50_000_000 : 20_000_000;
  try {
    recorder = new MediaRecorder(stream, { ...(type ? { mimeType: type } : {}), videoBitsPerSecond: bitrate });
    let failed = false;
    recorder.ondataavailable = event => { if (event.data.size) recordingChunks.push(event.data); };
    recorder.onerror = () => {
      failed = true;
      notify('Recording was interrupted. Save any playable part before continuing.');
    };
    recorder.onstop = () => {
      const mimeType = recorder.mimeType || type || 'video/mp4';
      const blob = new Blob(recordingChunks, { type: mimeType });
      recordingChunks = [];
      resetRecordControls();
      cameraDialog.close();
      if (!blob.size) {
        notify('The camera did not produce a video. Try recording with iPad camera.');
        return;
      }
      const extension = mimeType.includes('mp4') ? 'mp4' : 'webm';
      const filename = 'Apex-' + new Date().toISOString().replace(/[:.]/g, '-') + '.' + extension;
      openVideo(new File([blob], filename, { type: mimeType }), true).then(() => {
        if (failed) notify('Recording was interrupted. Check and save any usable part.');
        else notify('Clip ready. Use Save recording to keep a copy before closing the app.');
      });
    };
    recorder.start(1000);
    $('camera-mode').disabled = true;
    $('camera-close').disabled = true;
    $('system-camera').disabled = true;
    $('record').textContent = 'Stop';
    $('record').classList.add('recording');
    recordingStart = performance.now();
    recordingTick = setInterval(() => {
      $('camera-status').textContent = 'Recording · ' + formatTime((performance.now() - recordingStart) / 1000);
    }, 200);
  } catch {
    resetRecordControls();
    $('camera-status').textContent = 'This browser could not record this format. Use iPad camera.';
  }
});

$('save-recording').addEventListener('click', async () => {
  if (!state.file) return;
  try {
    if (navigator.canShare?.({ files: [state.file] })) {
      await navigator.share({ files: [state.file], title: 'Apex swimming clip' });
    } else {
      const link = document.createElement('a');
      link.href = state.url;
      link.download = state.file.name;
      link.click();
    }
    state.saved = true;
  } catch (error) {
    if (error.name !== 'AbortError') notify('The recording could not be shared. Try Save recording again.');
  }
});
window.addEventListener('beforeunload', event => {
  if (state.recorded && !state.saved) {
    event.preventDefault();
    event.returnValue = '';
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    video.pause();
    if (recorder?.state === 'recording') recorder.stop();
    else stopStream();
  } else {
    if (cameraDialog.open && !stream) startCamera();
    if (state.ready) acquireWakeLock();
  }
});

async function installOffline() {
  const status = $('offline-status');
  if (!('serviceWorker' in navigator) || !window.isSecureContext) {
    status.textContent = 'Offline setup needs HTTPS';
    return;
  }
  try {
    const registration = await navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' });
    function checkUpdate() {
      if (registration.waiting && navigator.serviceWorker.controller) $('update-app').hidden = false;
    }
    registration.addEventListener('updatefound', () => {
      registration.installing?.addEventListener('statechange', checkUpdate);
    });
    checkUpdate();
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((_, reject) => setTimeout(() => reject(new Error('Offline setup timed out')), 30000))
    ]);
    status.textContent = 'Offline ready';
    status.classList.add('ready');
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (applyingUpdate) location.reload();
    });
    $('update-app').addEventListener('click', () => {
      if (!video.paused || recorder?.state === 'recording') {
        notify('Pause the video and finish recording before updating.');
        return;
      }
      if (state.file && !confirm('Apply the update? Save any recording first. The current review will close.')) return;
      applyingUpdate = true;
      registration.waiting?.postMessage({ type: 'ACTIVATE' });
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && navigator.onLine) registration.update().catch(() => {});
    });
  } catch {
    status.textContent = 'Offline setup incomplete · reopen online';
  }
}
let applyingUpdate = false;
installOffline();
repaint();
