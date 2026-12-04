import { Game } from './core/Game.js';

/**
 * Entry point for Z-Night Phase 1.
 */
window.addEventListener('DOMContentLoaded', () => {
  const game = new Game();
  game.init().catch((err) => {
    console.error('Fatal initialization error:', err);
  });

  // Attach to window for dev inspection if needed
  window.__ZNIGHT__ = game;
});
