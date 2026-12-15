export function setupCamera({ beforeOpen, review }) {
  const byId = id => document.getElementById(id);
  const dialog = byId('camera-dialog');
  const preview = byId('camera-preview');
  const resolution = byId('camera-resolution');
  const fps = byId('camera-fps');
  const record = byId('record');
  const close = byId('camera-close');
  const status = byId('camera-status');
  const recovery = byId('recover-clip');
  let stream, recorder, generation = 0;
  let pending = Promise.resolve();

  function release() {
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
    preview.srcObject = null;
    record.disabled = true;
  }

  function matches(track) {
    if (!track || track.readyState !== 'live') return false;
    const s = track.getSettings();
    return Math.max(s.width, s.height) === +resolution.value &&
      Math.min(s.width, s.height) === +resolution.value * 9 / 16 &&
      Math.abs(s.frameRate - Number(fps.value)) <= Number(fps.value) * .005;
  }

  function configure() {
    const ticket = ++generation;
    release();
    status.textContent = 'Checking rear camera…';
    // Serialise requests because iPadOS can interrupt the previous camera stream.
    pending = pending.then(async () => {
      if (ticket !== generation) return;
      try {
        if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder ||
            !MediaRecorder.isTypeSupported('video/mp4')) throw new Error('MP4 camera recording is unavailable in this browser.');
        const width = +resolution.value, height = width * 9 / 16, rate = +fps.value;
        const constraints = { facingMode: { exact: 'environment' },
          frameRate: { min: rate * .995, ideal: rate, max: rate * 1.005 } };
        let next;
        for (const [w,h] of [[width,height],[height,width]]) {
          try {
            next = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
              ...constraints, width: {exact:w}, height: {exact:h}
            } });
            break;
          } catch (err) {
            if (ticket !== generation) return;
            if (err.name !== 'OverconstrainedError' || w === height) throw err;
          }
        }
        if (ticket !== generation) { next.getTracks().forEach(t => t.stop()); return; }
        stream = next;
        const track = next.getVideoTracks()[0];
        if (!matches(track)) throw new Error('The camera did not supply the selected resolution and frame rate. Choose another setting.');
        preview.srcObject = next;
        await preview.play();
        if (ticket !== generation) return;
        const s = track.getSettings();
        status.textContent = s.width + ' × ' + s.height + ' · ' + s.frameRate.toFixed(1) + ' fps camera input';
        record.disabled = false;
        track.onended = () => {
          if (stream !== next) return;
          if (recorder?.state === 'recording') recorder.stop();
          release();
          status.textContent = 'Camera disconnected. Reopen the camera to retry.';
        };
      } catch (err) {
        if (ticket !== generation) return;
        release();
        status.textContent = err.name === 'OverconstrainedError' ?
          'This rear camera cannot supply that combination here. Choose another resolution or frame rate.' :
          err.name === 'NotAllowedError' ? 'Allow camera access in Safari settings, then reopen the camera.' : err.message;
      }
    });
  }

  for (const id of ['open-camera','empty-record']) byId(id).onclick = () => {
    if (!beforeOpen()) return;
    dialog.showModal();
    configure();
  };
  resolution.onchange = fps.onchange = configure;
  close.onclick = () => dialog.close();
  dialog.oncancel = e => { if (recorder) e.preventDefault(); };
  dialog.onclose = () => {
    ++generation;
    release();
    if (recovery.hasAttribute('href')) URL.revokeObjectURL(recovery.href);
    recovery.removeAttribute('href');
    recovery.hidden = true;
  };

  record.onclick = () => {
    if (recorder) {
      if (recorder.state === 'recording') recorder.stop();
      record.disabled = true;
      return;
    }
    if (!matches(stream?.getVideoTracks()[0])) { configure(); return; }
    const chunks = [];
    try {
      const active = new MediaRecorder(stream, {mimeType:'video/mp4',
        videoBitsPerSecond: Math.round(+resolution.value * (+resolution.value * 9/16) * +fps.value * .12)});
      active.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      active.onerror = () => { status.textContent = 'Recording interrupted. Finishing captured video…'; };
      active.onstop = async () => {
        record.disabled = true;
        release();
        const file = new File(chunks, 'Apex-' + Date.now() + '.mp4', {type: active.mimeType});
        try {
          if (file.size && await review(file)) dialog.close();
          else {
            if (file.size) {
              recovery.href = URL.createObjectURL(file);
              recovery.download = file.name;
              recovery.hidden = false;
            }
            status.textContent = file.size ? 'Review could not open this clip. Save the captured file before closing.' : 'No video was captured.';
          }
        } finally {
          recorder = null;
          resolution.disabled = fps.disabled = close.disabled = false;
          record.textContent = 'Record';
          record.classList.remove('recording');
        }
      };
      active.start(1000);
      recorder = active;
      resolution.disabled = fps.disabled = close.disabled = true;
      record.textContent = 'Stop';
      record.classList.add('recording');
      status.textContent = 'Recording · ' + resolution.selectedOptions[0].text + ' · ' + fps.value + ' fps selected';
    } catch (err) { status.textContent = 'Recording could not start. ' + err.message; }
  };
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden || !dialog.open) return;
    if (recorder?.state === 'recording') recorder.stop();
    else if (!recorder && recovery.hidden) dialog.close();
  });
}
