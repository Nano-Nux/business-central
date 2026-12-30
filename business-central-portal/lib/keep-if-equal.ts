/**
 * Returns the current value when the next one has the same content. React and
 * the data hooks then see that nothing changed and do not load anything again.
 */
export function keepIfEqual<T>(current: T, next: T): T {
  return JSON.stringify(current) === JSON.stringify(next) ? current : next;
}
