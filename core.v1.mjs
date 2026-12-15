export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function formatTime(seconds) {
  const hundredths = Math.round(Math.max(0, Number.isFinite(seconds) ? seconds : 0) * 100);
  const minutes = Math.floor(hundredths / 6000);
  const remainder = Math.floor(hundredths / 100) % 60;
  return String(minutes).padStart(2, '0') + ':' +
    String(remainder).padStart(2, '0') + '.' + String(hundredths % 100).padStart(2, '0');
}

export class VideoStopwatch {
  running = false;
  base = 0;
  anchor = 0;

  read(mediaTime) {
    return this.base + (this.running ? Math.max(0, mediaTime - this.anchor) : 0);
  }

  toggle(mediaTime) {
    if (this.running) {
      this.base = this.read(mediaTime);
      this.running = false;
    } else {
      this.anchor = mediaTime;
      this.running = true;
    }
  }

  reset() {
    this.running = false;
    this.base = 0;
    this.anchor = 0;
  }
}

export class FrameTable {
  constructor(times) {
    this.times = times;
  }

  lowerBound(time) {
    let low = 0;
    let high = this.times.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (this.times[middle] < time) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  atOrBefore(time) {
    return this.times[Math.max(0, this.lowerBound(time + 0.000001) - 1)] ?? time;
  }

  step(time, direction) {
    const index = direction > 0
      ? this.lowerBound(time + 0.000001)
      : this.lowerBound(time - 0.000001) - 1;
    return this.times[index] ?? this.atOrBefore(time);
  }
}
