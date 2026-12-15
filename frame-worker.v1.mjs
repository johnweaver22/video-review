import { readMovieFrames } from './frames.v1.mjs';

self.onmessage = async event => {
  try {
    const result = await readMovieFrames(event.data);
    self.postMessage(result, [result.times.buffer]);
  } catch {
    self.postMessage({ unavailable: true });
  }
};
