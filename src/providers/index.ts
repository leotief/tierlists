import type { Provider } from './types.ts';
import { booksProvider } from './books.ts';

// Register new categories here (e.g. a TMDB-backed movies provider).
export const providers: Record<string, Provider> = {
  [booksProvider.info.id]: booksProvider,
};

