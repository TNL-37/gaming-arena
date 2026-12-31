import { Chess } from 'chess.js';
import {
  DIFFICULTY_LEVELS,
  evaluateBoard,
  rebuildChessFromHistoryWithChess,
  chooseBestChessMoveWithChess,
  getChessStatus,
} from '../../../supabase/functions/_shared/chessRules.js';

export { DIFFICULTY_LEVELS, evaluateBoard, getChessStatus };

export function rebuildChessFromHistory(history, fallbackFen = '') {
  return rebuildChessFromHistoryWithChess(Chess, history, fallbackFen);
}

export function chooseBestChessMove(fen, difficulty = 'medium', history = null) {
  return chooseBestChessMoveWithChess(Chess, fen, difficulty, history);
}
