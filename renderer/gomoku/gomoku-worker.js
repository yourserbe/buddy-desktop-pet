import { chooseMove } from './engine.mjs';
self.onmessage = (event) => {
  const { id, board, player, difficulty } = event.data || {};
  try {
    const move = chooseMove(board, player, difficulty);
    self.postMessage({ id, ok: true, move });
  } catch (error) {
    self.postMessage({ id, ok: false, error: String(error && error.message || error) });
  }
};
