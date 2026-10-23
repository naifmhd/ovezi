/** Keyboard frames and measureInWindow use window coordinates, including sheet/header offsets. */
export function keyboardOverlap(viewTop: number, viewHeight: number, keyboardTop: number) {
  if (keyboardTop <= 0) return 0;
  return Math.min(viewHeight, Math.max(0, viewTop + viewHeight - keyboardTop));
}
