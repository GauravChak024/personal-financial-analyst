/** Text → a LIKE pattern that finds it anywhere, with %, _ and \ taken literally. Use with ESCAPE '\'. */
export const likePattern = (text) => `%${String(text).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
