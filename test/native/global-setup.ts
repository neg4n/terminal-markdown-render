import { binary } from './harness.ts';

// Fails the whole run with one message when there is no binary to test.
export default function setup(): void {
  binary();
}
