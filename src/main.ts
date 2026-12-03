import './style.css';
import { Game } from './game';

declare global {
  interface Window {
    __skyduel?: Game;
  }
}

const game = new Game();
window.__skyduel = game;
