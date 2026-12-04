import './style.css';
import { Game } from './game';
import { initI18n } from './i18n';

declare global {
  interface Window {
    __skyduel?: Game;
  }
}

const game = new Game();
window.__skyduel = game;
initI18n();
