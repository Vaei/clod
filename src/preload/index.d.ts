import type { ClodApi } from '../shared/types';

declare global {
  interface Window {
    clod: ClodApi;
  }
}

export {};
