export async function convertTitle(title: string): Promise<string> {
  const result = title
    .trim()
    .toLowerCase()
    .replace(/(^|\s)\p{L}/gu, (initial) => initial.toUpperCase());
  // Unicode case expansion can exceed the v2 output bound even for valid input.
  return result.length > 200 ? "" : result;
}
