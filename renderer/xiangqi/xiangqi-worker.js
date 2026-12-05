import { chooseMove } from './engine.mjs';

self.onmessage = (event) => {
  const { id, board, color, difficulty } = event.data || {};
  try {
    const move = chooseMove(board, color, difficulty);
    self.postMessage({ id, ok: true, move });
  } catch (error) {
    self.postMessage({ id, ok: false, error: String(error && error.message || error) });
  }
};
