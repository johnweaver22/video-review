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
    preview.onresize = null;
    preview.srcObject = null;
    record.disabled = true;
  }

  function cameraFormat(track) {
    const settings = track.getSettings();
    const width = preview.videoWidth || settings.width;
    const height = preview.videoHeight || settings.height;
    const rate = settings.frameRate;
    const description = (width && height ? width + ' × ' + height : 'resolution unreported') +
      ' · ' + (rate > 0 ? rate.toFixed(1) + ' fps' : 'fps unreported');
    const matches = Math.max(width, height) === +resolution.value &&
      Math.min(width, height) === +resolution.value * 9 / 16 &&
      Math.abs(rate - Number(fps.value)) <= Number(fps.value) * .005;
    return { description, matches };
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
            next = await navigator.mediaDevices.getUserMedia({ audio: true, video: {
              ...constraints, width: {exact:w}, height: {exact:h}
            } });
            break;
          } catch (err) {
            if (ticket !== generation) return;
            if (err.name !== 'OverconstrainedError') throw err;
          }
        }
        if (!next) {
          next = await navigator.mediaDevices.getUserMedia({ audio: true, video: {
            facingMode: {exact:'environment'}, width: {ideal:width}, height: {ideal:height},
            frameRate: {ideal:rate}
          } });
        }
        if (ticket !== generation) { next.getTracks().forEach(t => t.stop()); return; }
        stream = next;
        const track = next.getVideoTracks()[0];
        preview.srcObject = next;
        await preview.play();
        if (ticket !== generation) return;
        if (!cameraFormat(track).matches && track.applyConstraints) {
          const portrait = preview.videoHeight > preview.videoWidth;
          try {
            await track.applyConstraints({
              width: {exact:portrait ? height : width}, height: {exact:portrait ? width : height},
              frameRate: constraints.frameRate
            });
          } catch (err) { if (err.name !== 'OverconstrainedError') throw err; }
        }
        if (ticket !== generation) return;
        const showFormat = () => {
          if (ticket !== generation || recorder) return;
          const format = cameraFormat(track);
          status.textContent = (track.label || 'Rear camera') + ' · ' + format.description +
          (format.matches ? '' : ' · Selected format unconfirmed. You can record the available feed.');
          record.textContent = format.matches ? 'Record' : 'Record available format';
        };
        preview.onresize = showFormat;
        showFormat();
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
          err.name === 'NotAllowedError' ? 'Allow camera and microphone access, then reopen the camera.' : err.message;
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
    const track = stream?.getVideoTracks()[0];
    if (!track || track.readyState !== 'live') { configure(); return; }
    const format = cameraFormat(track);
    if (!format.matches && !window.confirm('The rear camera reports ' + format.description +
        '. Record with that feed?')) return;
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
      status.textContent = 'Recording · ' + format.description;
    } catch (err) { status.textContent = 'Recording could not start. ' + err.message; }
  };
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden || !dialog.open) return;
    if (recorder?.state === 'recording') recorder.stop();
    else if (!recorder && recovery.hidden) dialog.close();
  });
}
